// Real controller, Broker and worker processes. Only model responses are simulated.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { HANDOFF_TEXT, REVIEW_TEXT, startMockProvider } from "./mock-responses.mjs";
import { resolveCodexProcess } from "../../plugin/broker-subagent/dist/codex-process.js";

const plugin = fileURLToPath(new URL("../../plugin/broker-subagent/",import.meta.url));
const win = process.platform === "win32";
const controllerBin = resolveCodexProcess(process.env.MIXAGENTS_BROKER_CODEX_BIN ?? "codex").command;
function isolatedEnvironment(home) {
  const env = { HOME:home, USERPROFILE:home, CODEX_HOME:home, PATH:process.env.PATH,
    LANG:"C.UTF-8", HTTP_PROXY:"http://127.0.0.1:9", HTTPS_PROXY:"http://127.0.0.1:9", NO_PROXY:"127.0.0.1,localhost" };
  if (win) {
    for (const key of ["SystemRoot","SystemDrive","ComSpec","WINDIR","PATHEXT","TEMP","TMP","ProgramFiles","ProgramData","USERNAME","USERDOMAIN"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    env.APPDATA = path.join(home,"AppData","Roaming");
    env.LOCALAPPDATA = path.join(home,"AppData","Local");
  }
  return env;
}

async function controller(home, workspace, installed = false) {
  const child = spawn(controllerBin, ["app-server","--stdio"], {
    cwd: workspace, stdio:["pipe","pipe","ignore"],
    env: { ...isolatedEnvironment(home),
      ...(!installed && { MIXAGENTS_BROKER_CONFIG: path.join(home,"broker.json"), OFFLINE_TEST_KEY:"local-only" }),
      ...(installed && win && { MIXAGENTS_BROKER_CREDENTIALS_JSON: JSON.stringify({ WORKER_API_KEY:"mock-worker-value" }) }) },
  });
  const lines=readline.createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send = value => child.stdin.write(JSON.stringify(value)+"\n");
  const receive = async () => {
    const {value,done}=await lines.next();
    assert.equal(done,false,"controller closed prematurely");
    return JSON.parse(value);
  };
  let id=0;
  async function rpc(method,params) {
    send({method,params,id:++id});
    for (;;) {
      const o=await receive();
      if(o.id!==id) continue;
      assert.ok(!o.error,method+" failed: "+JSON.stringify(o.error));
      return o.result;
    }
  }
  async function turn(threadId,text,additionalInput,expected="completed",effort="high") {
    const {turn:started}=await rpc("turn/start",{threadId,input:[{type:"text",text,text_elements:[]}],effort});
    const results=[];
    let steerId,steered=false;
    for (;;) {
      const o=await receive();
      if(steerId && o.id===steerId) {
        assert.ok(!o.error,JSON.stringify(o.error));
        assert.equal(o.result.turnId,started.id);
        steered=true;
        continue;
      }
      if(o.id!=null) {
        assert.equal(o.method,"mcpServer/elicitation/request");
        assert.equal(o.params._meta?.codex_approval_kind,"mcp_tool_call");
        assert.equal(o.params.serverName,"broker");
        send({id:o.id,result:{action:"accept",content:null,_meta:null}});
      }
      if(o.method==="item/completed" && o.params.item.type==="mcpToolCall") {
        const item=o.params.item;
        assert.equal(item.status,"completed",JSON.stringify([item.tool, item.error, item.result?.structuredContent?.code, item.result?.structuredContent?.message]));
        results.push(item.result.structuredContent);
        if (additionalInput && !steerId && item.tool===(additionalInput.after ?? "spawn_agent")) {
          await additionalInput.ready?.();
          steerId=++id;
          send({id:steerId,method:"turn/steer",params:{threadId,expectedTurnId:started.id,
            input:[{type:"text",text:additionalInput.text ?? additionalInput,text_elements:[]}]}});
        }
      }
      if(o.method==="turn/completed") {
        const parent=o.params.turn;
        assert.equal(parent.status,expected,JSON.stringify(parent.error));
        if (expected==="failed") assert.ok(parent.error?.message,"failed parent turn must carry an error");
        if (additionalInput) assert.ok(steered);
        return results;
      }
    }
  }
  async function close() {
    if(child.exitCode!==null || child.signalCode) return;
    const exit=once(child,"exit");
    child.stdin.end();
    const timeout=setTimeout(()=>child.kill(),3000);
    try { await exit; } finally { clearTimeout(timeout); }
  }
  try {
    await rpc("initialize",{clientInfo:{name:"restart_check",version:"1"},capabilities:{experimentalApi:true}});
    send({method:"initialized"});
    const hooks=(await rpc("hooks/list",{cwds:[workspace]})).data[0].hooks;
    const hook=hooks.find(h=>h.eventName==="userPromptSubmit");
    if (installed) {
      assert.equal(hooks.length, 3);
      assert.ok(hooks.every(h => h.pluginId === "broker-hooks@broker-subagent" && h.trustStatus === "untrusted"));
      const cfg = JSON.parse(await readFile(path.join(plugin,"..","broker-hooks","hooks/hooks.json"),"utf8"));
      for (const [event, [group]] of Object.entries(cfg.hooks)) {
        const item = hooks.find(h=>h.eventName.toLowerCase() === event.toLowerCase());
        assert.equal(item?.command, group.hooks[0][win ? "commandWindows" : "command"]);
      }
    } else {
      assert.ok(hook && hook.command.includes("switch.js") && hook.sourcePath===path.join(home,"hooks.json"));
    }
    if(hook.trustStatus!=="trusted") {
      await rpc("config/batchWrite",{reloadUserConfig:true,edits:hooks.map(h=>({
        keyPath:'hooks.state."'+h.key+'".trusted_hash',value:h.currentHash,mergeStrategy:"replace",
      }))});
    }
    return {rpc,turn,close};
  } catch(error) { await close();throw error; }
}

async function configure(home,workspace,mock) {
  const config={defaultRoute:"local",dataDir:path.join(home,"state"),workspaceRoots:[workspace],
    routes:{local:{description:"Local test",model:"mock-worker",provider:"mock_gateway",baseUrl:mock.origin+"/worker",
      envKey:"OFFLINE_TEST_KEY",contextWindow:600000,useWorkerCatalog:true,reasoningEffort:"max",maxAccess:"inherit"}}};
  await writeFile(path.join(home,"broker.json"),JSON.stringify(config));
  const command='"'+process.execPath+'" "'+path.join(plugin,"..","broker-hooks","dist","switch.js")+'"';
  await writeFile(path.join(home,"hooks.json"),JSON.stringify({hooks:{UserPromptSubmit:[{hooks:[{type:"command",command,timeout:5}]}]}}));
  await writeFile(path.join(home,"config.toml"),[
    'model="gpt-5.4"','model_provider="controller"','check_for_update_on_startup=false',
    '[model_providers.controller]','name="controller"','base_url="'+mock.origin+'/controller"','wire_api="responses"',
    '[projects.'+JSON.stringify(workspace)+']','trust_level="trusted"',
    '[mcp_servers.broker]','command='+JSON.stringify(process.execPath),
    'args='+JSON.stringify([path.join(plugin,"dist","server.js")]),
    'env_vars=["MIXAGENTS_BROKER_CONFIG","OFFLINE_TEST_KEY","PATH","HOME"]',
  ].join("\n"));
}

test("controller and Broker restart: discover and explicitly resume the original worker, with no background replay",
  {timeout:90_000}, async () => {
    const home=await realpath(await mkdtemp(path.join(tmpdir(),"broker-restore-")));
    const workspace=path.join(home,"project");
    await mkdir(workspace);
    let plan=[];
    const mock=await startMockProvider(()=>plan.shift());
    const traffic=()=>mock.responseRequests().filter(r=>r.path==="/worker/responses");
    let app;
    try {
      await configure(home,workspace,mock);
      app=await controller(home,workspace);
      const thread=(await app.rpc("thread/start",{cwd:workspace,ephemeral:false,sandbox:"workspace-write"})).thread.id;
      plan=[{name:"routes",args:{}},{name:"spawn_agent",args:{cwd:workspace,task:"[[mock:thinking]] first-context-marker",name:"writer",owns:["lib/parser"]}}];
      const [enabled,job]=await app.turn(thread,"/broker on start fixture");
      assert.ok(enabled.enabled && job.agentId);
      const [broker]=(await app.rpc("mcpServerStatus/list",{threadId:thread,serverName:"broker"})).data;
      const icons=broker.serverInfo.icons;
      assert.match(icons[0].src,/^data:image\/png;base64,/);
      assert.equal(Object.keys(broker.tools).length,8);
      for(const tool of Object.values(broker.tools)) assert.deepEqual(tool.icons,icons);
      assert.ok(mock.responseRequests().every(r=>!r.rawBody.includes(icons[0].src)));
      await mock.waitFor(r=>r.userText.includes("first-context-marker"),10000,"initial worker");
      const held=traffic()[0];
      assert.ok(held);
      plan=[{name:"routes",args:{}},{name:"interrupt_agent",args:{agentId:job.agentId}}];
      const [,stop]=await app.turn(thread,"pause the test worker");
      assert.equal(stop.agent.status,"interrupted");
      await app.close();
      app=await controller(home,workspace);
      const resumed=await app.rpc("thread/resume",{threadId:thread,excludeTurns:true});
      assert.equal(resumed.thread.id,thread);
      plan=[{name:"routes",args:{}},{name:"list_agents",args:{history:true}}];
      const [,list]=await app.turn(thread,"list only");
      assert.equal(list.agents.length,1);
      const found=list.agents[0];
      assert.equal(found.agentId,job.agentId);
      assert.equal(found.status,"interrupted");
      assert.deepEqual(found.owns,["lib/parser"]);
      assert.equal(found.name,"writer");
      assert.equal(found.restored,true);
      await new Promise(r=>setTimeout(r,400));
      assert.equal(traffic().length,1,"restoring and listing must not run any worker");
      plan=[{name:"send",args:{agentId:found.agentId,message:"continue [[reply:resumed]]"}},
        {name:"wait_agent",args:{agentIds:[found.agentId],timeoutMs:10000}}];
      const [continued,finished]=await app.turn(thread,"continue explicitly");
      assert.equal(continued.agentId,job.agentId);
      assert.equal(finished.agents[0].output,"mock final: resumed");
      assert.equal(traffic().length,2);
      assert.match(traffic()[1].rawBody,/first-context-marker/);
      assert.match(traffic()[1].userText,/continue/);
      assert.ok(traffic()[1].tools.includes("team_message"));

      // Exercise the actual parent model boundary, not just the MCP response.
      const before=mock.responseRequests().length;
      const pages=Math.ceil(HANDOFF_TEXT.length/4096);
      plan=[{name:"spawn_agent",args:{cwd:workspace,task:"[[mock:report]]",name:"reviewer"}},
        {name:"wait_agent",args:{waitForAll:true}},
        ...Array.from({length:pages},()=>({name:"read_report",args:{}}))];
      const [spawned,waited,...reads]=await app.turn(thread,"read the entire worker report");
      const messages=[...(spawned.updates??[]),...(waited.updates??[])];
      const parts=messages.filter(m=>m.kind==="review" && m.parts);
      assert.equal(parts.map(p=>p.message.slice(0,350)).join(""),REVIEW_TEXT);
      assert.ok(reads.map(r=>r.text).join("")===HANDOFF_TEXT);
      assert.equal(reads.at(-1).pendingReports,undefined);
      const controllerRequests=mock.responseRequests().slice(before).filter(r=>r.path==="/controller/responses");
      const visible=controllerRequests.at(-1).rawBody;
      for(const part of parts) assert.ok(visible.includes(part.message),"missing a review fragment from the controller input");
      for(const page of reads) assert.ok(visible.includes(page.text),"missing report text from the controller input at "+page.offset);
      assert.equal(traffic().length,4,"reading reports must not call the worker again");
      await app.close();
      app=await controller(home,workspace);
      await app.rpc("thread/resume",{threadId:thread,excludeTurns:true});
      plan=[{name:"wait_agent",args:{agentIds:[spawned.agentId]}},
        {name:"read_report",args:{offset:reads.at(-1).offset,reportId:reads[0].reportId}}];
      const [restored,tail]=await app.turn(thread,"read only the last page after restart");
      assert.equal(restored.agents[0].reportId,reads[0].reportId);
      assert.ok(tail.text.endsWith("END_OF_HANDOFF"));
      assert.equal(traffic().length,4);
    } finally {
      await app?.close();
      await mock.close();
      await rm(home,{recursive:true,force:true});
    }
  });

// Exercise real turn/steer and the prompt hook. A scripted controller chooses
// the tools. The test asserts the actual model input and overlapping streams,
// not the probability that any particular model will delegate.
test("a steered independent goal can start before the original worker finishes", {timeout:45000}, async()=>{
  const home=await realpath(await mkdtemp(path.join(tmpdir(),"broker-steer-")));
  const workspace=path.join(home,"project");
  await mkdir(workspace);
  const addition="Also chart the loss from the existing logs.";
  let stage=0, additionalRequest;
  const mock=await startMockProvider(record=>{
    if(stage===0){stage++;return {name:"routes",args:{}};}
    if(stage===1){stage++;return {name:"spawn_agent",args:{cwd:workspace,name:"metrics",scope:"accuracy",
      owns:["metrics.py"],task:"[[mock:thinking]] metric-fixture"}};}
    if(stage===2){
      if(!record.userText.includes(addition))return {hold:true};
      additionalRequest=record;
      stage++;
      return {name:"spawn_agent",args:{cwd:workspace,name:"curve",scope:"plot",owns:["loss.png"],
        task:"[[mock:thinking]] curve-fixture"}};
    }
    if(stage===3){stage++;return {name:"wait_agent",args:{waitForAll:true}};}
  });
  let app;
  try {
    await configure(home,workspace,mock);
    app=await controller(home,workspace);
    const thread=(await app.rpc("thread/start",{cwd:workspace,ephemeral:false,sandbox:"workspace-write"})).thread.id;
    const done=app.turn(thread,"/broker on Check the accuracy metric.",addition);
    const worker=key=>mock.waitFor(r=>r.path==="/worker/responses" && r.userText.includes(key),15000,key);
    const [a,b]=await Promise.race([Promise.all([worker("metric-fixture"),worker("curve-fixture")]),
      done.then(()=>{throw new Error("Parent finished before the second dispatch");})]);
    assert.ok(!a.closed && !b.closed);
    assert.doesNotMatch(b.userText,/metric-fixture/);
    const messages=additionalRequest.body.input;
    const start=messages.findLastIndex(x=>x.role==="user"&&JSON.stringify(x).includes(addition));
    assert.ok(start>=0);
    const context=JSON.stringify(messages.slice(start+1).filter(x=>x.role==="developer"));
    assert.match(context,/New input during this turn/);
    assert.match(context,/dispatch it now/);
    assert.ok(!context.includes(addition));
    a.finish();b.finish();
    const [routes,first,second,waited]=await done;
    assert.ok(routes.enabled);
    assert.notEqual(first.agentId,second.agentId);
    assert.equal(second.team.running,2);
    assert.equal(waited.agents.filter(x=>x.status==="completed").length,2);
  } finally {
    await app?.close();await mock.close();await rm(home,{recursive:true,force:true});
  }
});

test("Ultra omits ordinary Broker hints, preserves explicit controls and restores a prior opt-in", {timeout:60000}, async()=>{
  const home=await realpath(await mkdtemp(path.join(tmpdir(),"broker-effort-")));
  const workspace=path.join(home,"project");
  const hints=[];
  const mock=await startMockProvider(record=>{
    const input=record.body.input;
    if(input.at(-1)?.type==="function_call_output")return;
    const latest=input.findLastIndex(item=>item.role==="user");
    const context=JSON.stringify(input.slice(latest+1).filter(item=>item.role==="developer"));
    hints.push(context);
    if (/routes/.test(context) && /Broker/.test(context)) return {name:"routes",args:{}};
  });
  let app;
  try {
    await mkdir(workspace);
    await configure(home,workspace,mock);
    app=await controller(home,workspace);
    const thread=(await app.rpc("thread/start",{cwd:workspace,ephemeral:false,sandbox:"workspace-write"})).thread.id;
    const turn=(text,effort)=>app.turn(thread,text,undefined,"completed",effort);
    const [on]=await turn("$broker-on","high");
    assert.equal(on.enabled,true);
    for(const text of ["continue","another goal"]) {
      assert.deepEqual(await turn(text,"ultra"),[]);
      assert.doesNotMatch(hints.at(-1),/Broker opt-in|replan|routes.enabled|Broker is OFF/);
    }
    const [status]=await turn("$broker status","ultra");
    assert.equal(status.blockedBy,"ultra");
    assert.equal(status.enabled,false);
    const [back]=await turn("continue outside Ultra","high");
    assert.equal(back.enabled,true);
    assert.equal(mock.responseRequests().filter(r=>r.path==="/worker/responses").length,0);
  } finally {await app?.close();await mock.close();await rm(home,{recursive:true,force:true});}
});

// A new user's local install. No hand-written MCP config, global AGENTS.md,
// copied skills, live provider credentials or pre-existing hook trust.
async function installFixture(home,workspace,mock) {
  const env = isolatedEnvironment(home);
  const config = win ? path.join(env.APPDATA,"MixAgents") : path.join(home,".config","mixagents");
  const root = fileURLToPath(new URL("../../../../",import.meta.url));
  await mkdir(workspace);
  await mkdir(config,{recursive:true,mode:0o700});
  const example = JSON.parse(await readFile(path.join(root,"packages/broker/examples/broker.example.json"),"utf8"));
  const route = example.routes[example.defaultRoute];
  Object.assign(route,{provider:"third_party",model:"test-worker",baseUrl:mock.origin+"/worker"});
  await writeFile(path.join(config,"broker.json"),"\uFEFF" + JSON.stringify({...example,maxConcurrentAgents:1}));
  if (!win) await writeFile(path.join(config,"credentials.json"),JSON.stringify({WORKER_API_KEY:"mock-worker-value"}),{mode:0o600});
  await writeFile(path.join(home,"config.toml"),[
    'model="gpt-5.4"','model_provider="controller"','check_for_update_on_startup=false',
    '[model_providers.controller]','name="controller"','base_url="'+mock.origin+'/controller"','wire_api="responses"','stream_max_retries=1','request_max_retries=0',
    '[projects.'+JSON.stringify(workspace)+']','trust_level="trusted"',
  ].join("\n"));
  execFileSync(process.execPath,[path.join(root,"packages/broker/scripts/install.mjs"),"--local",root],{
    cwd:workspace, env, timeout:60000,
  });
  return controller(home,workspace,true);
}

test("a fresh user can install, opt in, delegate to a configured route and switch off", {timeout:120000},async()=>{
  const home = await realpath(await mkdtemp(path.join(tmpdir(),"broker new 用户-")));
  const workspace = path.join(home,"project");
  const plans = [];
  const mock = await startMockProvider(()=>plans.shift());
  let app;
  try {
    app = await installFixture(home,workspace,mock);
    const thread=(await app.rpc("thread/start",{cwd:workspace,ephemeral:false,sandbox:"workspace-write"})).thread.id;
    plans.push({name:"routes",args:{}});
    const [initial]=await app.turn(thread,"$broker status");
    assert.equal(initial.enabled,false);
    const route=initial.routes.find(r=>r.default);
    assert.equal(route?.model,"test-worker");
    assert.equal(route.available,true);
    assert.equal(route.maxAccess,"inherit");
    assert.equal(mock.responseRequests().filter(r=>r.path==="/worker/responses").length,0);
    if (win) assert.equal(initial.parentDelivery,"fallback");
    plans.push({name:"routes",args:{}},{name:"spawn_agent",args:{cwd:workspace,task:"[[reply:independent]]",name:"reader",role:"explorer"}},
      {name:"wait_agent",args:{waitForAll:true}});
    const [enabled,worker,waited]=await app.turn(thread,"$broker-subagent:broker-on Inspect the workspace");
    assert.equal(enabled.enabled,true, JSON.stringify(enabled));
    assert.equal(worker.model,"test-worker");
    assert.equal(worker.role,"explorer");
    assert.equal(worker.sandbox,"read-only");
    assert.equal(waited.agents[0].status,"completed");
    const delivery = [...(worker.updates ?? []),...(waited.updates ?? [])]
      .find(update => update.kind === "completed" && update.agentId === worker.agentId);
    assert.equal(delivery?.message,"mock final: independent");
    const requests=mock.responseRequests().filter(r=>r.path==="/worker/responses");
    assert.equal(requests.length,1);
    assert.equal(requests[0].authorization,"Bearer mock-worker-value");
    // Windows runners without a usable write sandbox are covered by the
    // fail-closed test in real-codex.test.mjs.
    if (!win) {
      plans.push({name:"spawn_agent",args:{cwd:workspace,task:"[[reply:implementation]]",name:"writer",role:"implementer"}},
        {name:"wait_agent",args:{waitForAll:true}});
      const [writer,done]=await app.turn(thread,"Implement the change");
      assert.equal(writer.role,"implementer");
      assert.equal(writer.sandbox,"workspace-write");
      assert.ok(done.agents.some(a=>a.agentId===writer.agentId && a.status==="completed"));
      assert.deepEqual(mock.responseRequests().filter(r=>r.path==="/worker/responses").map(r=>r.turn.sandbox_mode),
        ["read-only","workspace-write"]);
    }
    plans.push({name:"routes",args:{}});
    assert.equal((await app.turn(thread,"$broker-off"))[0].enabled,false);
    assert.equal(mock.responseRequests().filter(r=>r.path==="/worker/responses").length,win ? 1 : 2);
  } finally {
    await app?.close();
    await mock.close();
    await rm(home,{recursive:true,force:true,maxRetries:8});
  }
});

test("an existing chat recovers from stale hook trust and a real controller stop closes its worker", {timeout:90000},async()=>{
  const home=await realpath(await mkdtemp(path.join(tmpdir(),"broker-reload-")));
  const workspace=path.join(home,"project");
  const routes={name:"routes",args:{}},plan=[];
  const mock=await startMockProvider(()=>plan.shift());
  let app;
  try {
    app=await installFixture(home,workspace,mock);
    const hooks=(await app.rpc("hooks/list",{cwds:[workspace]})).data[0].hooks;
    const edit=(stale,reloadUserConfig)=>app.rpc("config/batchWrite",{reloadUserConfig,edits:hooks.map(h=>({
      keyPath:'hooks.state."'+h.key+'".trusted_hash',mergeStrategy:"replace",
      value:stale ? h.currentHash.split("/")[0]+"/sha256:"+"0".repeat(64) : h.currentHash,
    }))});
    await edit(true,true);
    const threadId=(await app.rpc("thread/start",{cwd:workspace,ephemeral:false,sandbox:"workspace-write"})).thread.id;
    await edit(false,false);
    plan.push(routes);
    const [missed]=await app.turn(threadId,"$broker-on");
    assert.equal(missed.enabled,false);
    assert.equal(missed.blockedBy,"hook_unconfirmed");
    await app.rpc("config/batchWrite",{edits:[],reloadUserConfig:true});
    plan.push(routes,{name:"spawn_agent",args:{cwd:workspace,role:"explorer",task:"[[mock:thinking]] reload-worker"}});
    const [on,job]=await app.turn(threadId,"$broker-on start a worker");
    assert.equal(on.enabled,true);
    assert.ok(job.agentId);
    const active=await mock.waitFor(r=>r.path==="/worker/responses"&&r.userText.includes("reload-worker"),10000,"live worker");
    plan.push({hold:true});
    const {turn}=await app.rpc("turn/start",{threadId,input:[{type:"text",text:"stop fixture",text_elements:[]}],effort:"high"});
    await mock.waitFor(r=>r.path==="/controller/responses"&&r.userText.includes("stop fixture"),10000,"live controller");
    await app.rpc("config/batchWrite",{edits:[],reloadUserConfig:true});
    const {data}=await app.rpc("thread/turns/list",{threadId,limit:1,sortDirection:"desc",itemsView:"notLoaded"});
    assert.equal(data[0].id,turn.id);
    assert.equal(data[0].status,"inProgress");
    assert.ok(!active.closed);
    await app.rpc("turn/interrupt",{threadId,turnId:turn.id});
    const hash=s=>createHash("sha256").update(s).digest("hex");
    const stop=path.join(home,".local","state","mixagents-broker","enabled",hash(threadId)+".stop");
    for(let i=0;i<120&&!active.closed;i++)await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(await readFile(stop,"utf8"),hash(turn.id));
    assert.equal(active.closed,true);
    plan.push(routes);
    const [off]=await app.turn(threadId,"$broker-off");
    assert.equal(off.enabled,false);
    assert.equal(off.blockedBy,null);
    assert.equal(off.capacity.running+off.capacity.queued,0);
    assert.equal(mock.responseRequests().filter(r=>r.path==="/worker/responses").length,1);
  } finally {
    await app?.close();await mock.close();await rm(home,{recursive:true,force:true,maxRetries:5});
  }
});

test("direct on replans an off turn and direct off hands back a quiet workspace", {timeout:60000}, async()=>{
  const home=await realpath(await mkdtemp(path.join(tmpdir(),"broker-switch-")));
  const workspace=path.join(home,"project");
  const routes={name:"routes",args:{}};
  const plan=[];
  const guidance=[];
  const mock=await startMockProvider(record=>{
    const steer=plan[0];
    if(typeof steer==="string") {
      if(!record.userText.includes(steer)) return {hold:true};
      plan.shift();
      const input=record.body.input;
      const last=input.findLastIndex(x=>x.role==="user");
      guidance.push(JSON.stringify(input.slice(last+1).filter(x=>x.role==="developer")));
    }
    return plan.shift();
  });
  const traffic=()=>mock.responseRequests().filter(r=>r.path==="/worker/responses");
  let app,active;
  try {
    app=await installFixture(home,workspace,mock);
    const thread=(await app.rpc("thread/start",{cwd:workspace,ephemeral:false,sandbox:"workspace-write"})).thread.id;
    plan.push(routes,"broker on",routes,{name:"spawn_agent",args:{cwd:workspace,role:"explorer",task:"[[reply:delegated]]"}},
      {name:"wait_agent",args:{waitForAll:true}});
    const [before,on,,done]=await app.turn(thread,"Inspect the parser and tests",{after:"routes",text:"broker on"});
    assert.equal(before.enabled,false);
    assert.equal(on.enabled,true);
    assert.match(guidance[0],/replan.*dispatch/i);
    assert.equal(done.agents[0].status,"completed");

    plan.push({name:"spawn_agent",args:{cwd:workspace,tasks:[
      {name:"writer",task:"[[mock:thinking]] live-work",owns:["file.txt"]},
      {name:"pending",task:"must-not-start"},
    ]}},"broker off",routes,{name:"list_agents",args:{}});
    const [batch,off,snapshot]=await app.turn(thread,"Continue with changes and tests",{
      text:"broker off",ready:async()=>{
        active=await mock.waitFor(r=>r.path==="/worker/responses" && r.userText.includes("live-work"),10000,"live worker");
        assert.ok(!active.closed);
      },
    });
    assert.equal(batch.agents[1].status,"queued");
    assert.match(guidance[1],/take over.*continue/i);
    assert.equal(off.enabled,false);
    assert.equal(off.capacity.running+off.capacity.queued,0);
    for(const worker of batch.agents) {
      assert.equal(snapshot.agents.find(a=>a.name===worker.name)?.status,"interrupted");
    }
    assert.ok(active.closed);
    for(const command of ["broker on","broker off"]) {
      plan.push(routes);
      const [mode]=await app.turn(thread,command);
      assert.equal(mode.enabled,command==="broker on");
      assert.equal(mode.capacity.running+mode.capacity.queued,0);
    }
    assert.equal(traffic().length,2);
  } finally {
    await app?.close();await mock.close();await rm(home,{recursive:true,force:true,maxRetries:5});
  }
});

// A fresh local install with a non-ephemeral CLI thread: terminal controller
// request failures must cancel only this parent's workers, while a transient
// SSE failure that retries successfully must preserve them.
test("a fresh user's terminal parent failures cancel active and queued workers while a successful retry preserves them",
  {timeout:120000}, async () => {
    const home = await realpath(await mkdtemp(path.join(tmpdir(),"broker-stream-guard-")));
    const workspace = path.join(home,"project");
    let plan = [];
    const mock = await startMockProvider(()=>plan.shift());
    let app;
    const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
    async function waitUntil(check, timeoutMs, description) {
      const deadline = Date.now() + timeoutMs;
      while (!check()) {
        if (Date.now() >= deadline) throw new Error(description);
        await wait(50);
      }
    }
    const workerTraffic = tag => mock.responseRequests().filter(
      r => r.path === "/worker/responses" && r.rawBody.includes(tag),
    );
    const controllerTraffic = tag => mock.responseRequests().filter(
      r => r.path === "/controller/responses" && r.rawBody.includes(tag),
    );
    try {
      app = await installFixture(home,workspace,mock);
      const cases = [
        ["request-failed","failed",[{failure:"failed"}],3],
        ["sse-dropped","failed",[{failure:"disconnect"},{failure:"disconnect"}],4],
        ["sse-retried","completed",[{failure:"disconnect",delayMs:1300}],4],
      ];
      const failed = [];
      for (const [tag,expected,failures,expectedControllerRequests] of cases) {
        const thread = (await app.rpc("thread/start",{
          cwd:workspace,ephemeral:false,sandbox:"workspace-write",
        })).thread.id;
        plan = [
          {name:"routes",args:{}},
          {name:"spawn_agent",args:{cwd:workspace,tasks:[
            {name:"active",role:"explorer",task:`[[mock:thinking]] ${tag}-active`},
            {name:"queued",role:"reviewer",task:`[[reply:${tag}-queued]]`},
          ]}},
          ...failures,
        ];
        const pending = app.turn(thread,`$broker-on Run ${tag} fixture`,undefined,expected)
          .then(outcome=>({outcome}),error=>({error}));
        const first = await mock.waitFor(
          r => r.path === "/worker/responses" && r.rawBody.includes(tag+"-active"),
          10000,`${tag} streaming worker`,
        );
        assert.equal(typeof first.finish,"function","the active worker must be streaming");
        await waitUntil(()=>controllerTraffic(tag).length>=3,10000,`${tag} failing controller request`);
        assert.ok(!first.closed,"the active worker must still be streaming when the controller request fails");
        const settled = await pending;
        if (settled.error) throw settled.error;
        const {outcome} = settled;
        const [routes,job] = outcome;
        assert.equal(routes.enabled,true);
        assert.equal(job.agents.length,2);
        assert.ok(["starting","running"].includes(job.agents[0].status));
        assert.equal(job.agents[1].status,"queued");

        if (expected === "failed") {
          failed.push([tag,expectedControllerRequests]);
          const failedAt = Date.now();
          await waitUntil(()=>first.closed===true,6000,
            `${tag} worker stream did not close automatically within 6s of controller failure`);
          assert.ok(Date.now()-failedAt<=6000);
          await wait(500);
          assert.equal(workerTraffic(tag).length,1,"the queued worker must never start after terminal failure");
          const attempts = controllerTraffic(tag);
          assert.equal(attempts.length,expectedControllerRequests,
            "a terminal controller failure must not make another model call without user input");
          assert.equal(attempts.filter(r=>r.failure==="failed").length,tag==="request-failed"?1:0);
          assert.equal(attempts.filter(r=>r.failure==="disconnect").length,tag==="sse-dropped"?2:0);
          continue;
        }
        const attempts = controllerTraffic(tag);
        assert.equal(attempts.length,expectedControllerRequests,
          "a transient SSE drop must retry once and complete");
        assert.equal(attempts.filter(r=>r.failure==="disconnect").length,1);
        await wait(1500);
        assert.ok(!first.closed,"a successful retry and completed controller turn must not cancel the worker");
        assert.equal(workerTraffic(tag).length,1,"the queued worker must wait until the active one finishes");
        first.finish();
        const second = await mock.waitFor(
          r => r.path === "/worker/responses" && r.rawBody.includes(tag+"-queued"),
          10000,`${tag} queued worker after manual finish`,
        );
        assert.ok(second);
        await wait(250);
        assert.equal(workerTraffic(tag).length,2,"the queued worker starts only after the fixture finishes");
        assert.equal(controllerTraffic(tag).length,expectedControllerRequests,
          "finishing workers must not call the controller model");
      }
      for (const [tag,expectedCount] of failed) {
        assert.equal(workerTraffic(tag).length,1,`${tag} must stay cancelled`);
        assert.equal(controllerTraffic(tag).length,expectedCount,`${tag} must not resume or call the model`);
      }
    } finally {
      await app?.close();
      await mock.close();
      await rm(home,{recursive:true,force:true,maxRetries:8});
    }
  });
