import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { HANDOFF_TEXT, REVIEW_TEXT, startMockProvider } from "./mock-responses.mjs";

const dist=fileURLToPath(new URL("../../plugin/broker-subagent/dist/",import.meta.url));

test("real parent and Broker deliver directly despite a clipped Code Mode wrapper and retain read_report",
  {timeout:60000,skip:process.platform!=="linux"},async()=>{
    const home=await mkdtemp(path.join(tmpdir(),"mail-e2e-"));
    const cwd=path.join(home,"project"),codex=path.join(home,".codex");
    const control=path.join(codex,"app-server-control"),sock=path.join(control,"app-server-control.sock");
    const state=path.join(home,".local","state","mixagents-broker");
    let step=0,proc,ws;
    let release;
    const overlap=new Promise(resolve=>{release=resolve;});
    const ownerCalls=[];
    const mock=await startMockProvider(record=>{
      ownerCalls.push(record);
      if(step++===0) return {overlap,code:
        'const j=await tools.mcp__broker__spawn_agent({cwd:'+JSON.stringify(cwd)+',name:"inspector",task:"[[mock:report]]",role:"reviewer"});'+
        'const w=await tools.mcp__broker__wait_agent({waitForAll:true});'+
        'const value=w.structuredContent||JSON.parse(w.content[0].text);'+
        'store("report",value.agents[0].reportId);'+
        'text("WRAPPER_PREVIEW "+String(value.agents[0].output).slice(0,350));'
      };
      if(step===2)return {code:
        'const r=await tools.mcp__broker__read_report({reportId:load("report"),offset:0});'+
        'const v=r.structuredContent||JSON.parse(r.content[0].text);text("RECOVERED "+v.text.startsWith("FIRST_MARKER"));'};
      if(step===4)return {code:
        'await tools.mcp__broker__spawn_agent({cwd:'+JSON.stringify(cwd)+',name:"late",task:"[[mock:thinking]] delayed_fixture"});text("started")'};
      if(step===5)return {hold:true};
      if(step===10)return {code:
        'await tools.mcp__broker__spawn_agent({cwd:'+JSON.stringify(cwd)+',name:"stream",task:"[[mock:thinking]] socket_failure"});text("started")'};
      if(step===11)return {failure:"failed",delayMs:700};
      if(step===7)return {code:
        'const x=await tools.mcp__broker__spawn_agent({cwd:'+JSON.stringify(cwd)+',scope:"gate",context:"x".repeat(7000)+"BRIEF_END",tasks:['+
        '{name:"gated",role:"reviewer",task:"[[mock:report]]",requireReview:true},'+
        '{name:"consumer",task:"downstream-marker",dependsOn:["gated"]}]});'+
        'const a=x.structuredContent.agents; store("ids",a.map(w=>w.agentId));'+
        'const w=await tools.mcp__broker__wait_agent({agentIds:load("ids"),waitForAll:true});'+
        'const bad=await tools.mcp__broker__release_dependency({agentId:a[0].agentId,targets:["consumer"]});'+
        'text(bad.structuredContent.code);'
      };
      if(step===8){
        const receipts=record.body.input.filter(x=>x.type==="agent_message" && x.author==="/root/broker_gated")
          .map(x=>/Delivery receipt: ([a-f0-9]{32})/.exec(x.content[0].text)?.[1]).filter(Boolean);
        return {code:
          'const a=load("ids");const ok=await tools.mcp__broker__release_dependency({agentId:a[0],targets:["consumer"],receipts:'+JSON.stringify(receipts)+'});'+
          'text(ok.isError?"RELEASE_FAILED":"RELEASE_OK");'+
          'if(!ok.isError)await tools.mcp__broker__wait_agent({agentIds:[a[1]],waitForAll:true});'
        };
      }
    });
    try {
      await mkdir(cwd);
      for(const dir of [control,state]) await mkdir(dir,{recursive:true,mode:0o700});
      const arm=path.join(state,"native-mail-v1.json");
      await writeFile(arm,JSON.stringify({version:1,provider:"controller"}),{mode:0o600});
      const config={defaultRoute:"local",dataDir:path.join(home,"state"),workspaceRoots:[cwd],
        routes:{local:{description:"Local test",model:"mock-worker",provider:"mock_gateway",baseUrl:mock.origin+"/worker",
          envKey:"OFFLINE_TEST_KEY",contextWindow:600000,useWorkerCatalog:true,reasoningEffort:"max",maxAccess:"inherit"}}};
      await writeFile(path.join(home,"broker.json"),JSON.stringify(config));
      const command='"'+process.execPath+'" "'+path.join(dist,"../../broker-hooks/dist/switch.js")+'"';
      await writeFile(path.join(codex,"hooks.json"),JSON.stringify({hooks:{UserPromptSubmit:[{hooks:[{type:"command",command,timeout:5}]}]}}));
      await writeFile(path.join(codex,"config.toml"),[
        'sqlite_home='+JSON.stringify(path.join(home,"private-sqlite")),
        'model="gpt-5.4"','model_provider="controller"','check_for_update_on_startup=false',
        '[model_providers.controller]','name="controller"','base_url="'+mock.origin+'/controller"','wire_api="responses"',
        '[features]','code_mode=true','defer_mailbox_preemption=true','wake_on_agent_messages=false','multi_agent_v2=false',
        '[projects.'+JSON.stringify(cwd)+']','trust_level="trusted"',
        '[mcp_servers.broker]','command='+JSON.stringify(process.execPath),
        'args='+JSON.stringify([path.join(dist,"server.js")]),
        'env_vars=["MIXAGENTS_BROKER_CONFIG","OFFLINE_TEST_KEY","PATH","HOME"]',
      ].join("\n"));
      await delay(30);
      proc=spawn(process.env.MIXAGENTS_BROKER_CODEX_BIN??"codex",["app-server","--listen","unix://"+sock],{
        cwd,stdio:"ignore",env:{HOME:home,CODEX_HOME:codex,PATH:process.env.PATH,LANG:"C.UTF-8",
          MIXAGENTS_BROKER_CONFIG:path.join(home,"broker.json"),OFFLINE_TEST_KEY:"test",
          HTTP_PROXY:"http://127.0.0.1:9",HTTPS_PROXY:"http://127.0.0.1:9",NO_PROXY:"127.0.0.1,localhost"}});
      for(let i=0;i<150;i++) {try{await access(sock);break}catch{await delay(50)}}
      ws=new WebSocket("ws+unix://"+sock+":/");
      await once(ws,"open");
      const callbacks=new Map(),results=[];
      const send=m=>ws.send(JSON.stringify(m));
      let seq=0;
      const rpc=(method,params)=>new Promise((resolve,reject)=>{
        const id=++seq;
        callbacks.set(id,m=>m.error?reject(new Error(method+" "+m.error.code)):resolve(m.result));
        send({id,method,params});
      });
      const events=[];
      ws.on("message",raw=>{
        const m=JSON.parse(raw.toString());
        if(m.method==="mcpServer/elicitation/request"&&m.params.serverName==="broker"&&m.params._meta?.codex_approval_kind==="mcp_tool_call"){
          send({id:m.id,result:{action:"accept",content:null,_meta:null}});
        }
        if(m.method==="item/completed"&&m.params.item.type==="mcpToolCall"){
          results.push(m.params.item.result?.structuredContent);
          if(m.params.item.tool==="wait_agent")release();
        }
        if(m.method==="turn/completed")events.push(m.params.turn.status);
        if(!m.method)callbacks.get(m.id)?.(m);
      });
      await rpc("initialize",{clientInfo:{name:"broker_mail_test",version:"1"},capabilities:{experimentalApi:true}});
      send({method:"initialized"});
      const hook=(await rpc("hooks/list",{cwds:[cwd]})).data[0].hooks.find(h=>h.eventName==="userPromptSubmit");
      assert.equal(hook.sourcePath,path.join(codex,"hooks.json"));
      await rpc("config/batchWrite",{reloadUserConfig:true,edits:[
        {keyPath:'hooks.state."'+hook.key+'".trusted_hash',value:hook.currentHash,mergeStrategy:"replace"}]});
      const threadId=(await rpc("thread/start",{cwd,ephemeral:false,sandbox:"workspace-write"})).thread.id;
      await rpc("turn/start",{threadId,input:[{type:"text",text:"/broker on synthetic check",text_elements:[]}],effort:"high"});
      const guard=setTimeout(release,5000);
      for(let i=0;i<400&&!events.length;i++)await delay(50);
      clearTimeout(guard);
      await delay(200);
      assert.deepEqual(events,["completed"]);
      const inputs=ownerCalls[1].body.input;
      const mail=inputs.filter(x=>x.type==="agent_message");
      const previews=JSON.stringify(inputs.filter(x=>x.type==="custom_tool_call_output"));
      assert.ok(previews.includes("WRAPPER_PREVIEW")&&!previews.includes("END_OF_HANDOFF"));
      assert.ok(previews.includes("TOOL_AFTER_MAIL"),"mail preempted a later tool in the same response");
      assert.ok(ownerCalls.at(-1).rawBody.includes("RECOVERED true"));
      assert.equal(mail.length,2,JSON.stringify(results.map(r=>r?.updates?.map(u=>[u.kind,u.parentDelivery]))));
      for(const [i,body] of [REVIEW_TEXT,HANDOFF_TEXT].entries()){
        assert.equal(mail[i].author,"/root/broker_inspector");
        assert.equal(mail[i].recipient,"/root");
        assert.ok(mail[i].content[0].text.startsWith("Message Type: "+(i?"FINAL_ANSWER":"MESSAGE")));
        assert.ok(mail[i].content[0].text.endsWith(body));
      }
      assert.ok(!inputs.some(x=>x.type==="message"&&JSON.stringify(x).includes("END_OF_HANDOFF")));
      const handoff=results.flatMap(r=>r?.updates??[]).find(x=>x.parentDelivery==="accepted"&&x.truncated);
      assert.ok(handoff?.reportId);
      const latest=await rpc("mcpServer/tool/call",{threadId,server:"broker",tool:"routes",arguments:{}});
      assert.equal(latest.structuredContent.parentDelivery,"available");
      assert.equal(ownerCalls.length,3);
      assert.equal(mock.responseRequests().filter(r=>r.path==="/worker/responses").length,2);
      // Keep this test's worker alive deliberately: even without the production
      // Interrupt hook, a late result must not enter or wake a stopped parent.
      const second=(await rpc("turn/start",{threadId,input:[{type:"text",text:"test late completion",text_elements:[]}],effort:"high"})).turn.id;
      const late=await mock.waitFor(r=>r.path==="/worker/responses"&&r.userText.includes("delayed_fixture"),10000,"late worker");
      for(let i=0;i<150&&ownerCalls.length<5;i++)await delay(50);
      assert.equal(ownerCalls.length,5);
      await rpc("turn/interrupt",{threadId,turnId:second});
      for(let i=0;i<100&&events.length<2;i++)await delay(25);
      assert.equal(events.at(-1),"interrupted");
      late.finish();
      await delay(1100);
      assert.equal(ownerCalls.length,5);
      assert.equal(events.length,2);
      await rpc("turn/start",{threadId,input:[{type:"text",text:"manual continuation",text_elements:[]}],effort:"high"});
      for(let i=0;i<120&&events.length<3;i++)await delay(50);
      assert.deepEqual(events,["completed","interrupted","completed"]);
      assert.equal(ownerCalls.length,6);
      assert.equal(ownerCalls.at(-1).body.input.filter(x=>x.type==="agent_message").length,2);
      assert.ok(!ownerCalls.at(-1).rawBody.includes("original handoff"));
      // An accepted injection in the same tool batch is not proof that the
      // controller received the body. The next request contains both receipts.
      await rpc("turn/start",{threadId,input:[{type:"text",text:"verify review boundary",text_elements:[]}],effort:"high"});
      for(let i=0;i<300&&events.length<4;i++)await delay(50);
      assert.equal(events.at(-1),"completed");
      assert.equal(ownerCalls.length,9);
      const verify=ownerCalls[7].body.input;
      assert.ok(verify.some(x=>x.type==="custom_tool_call_output" && JSON.stringify(x).includes("report_incomplete")));
      assert.equal(verify.filter(x=>x.type==="agent_message" && x.author==="/root/broker_gated" &&
        /Delivery receipt: [a-f0-9]{32}/.test(x.content[0].text)).length,2);
      assert.ok(ownerCalls[8].rawBody.includes("RELEASE_OK"));
      const downstream=mock.responseRequests().filter(r=>r.path==="/worker/responses" && r.userText.includes("downstream-marker"));
      assert.equal(downstream.length,1);
      assert.ok(downstream[0].userText.includes("BRIEF_END"));
      assert.ok(downstream[0].userText.includes("END_OF_HANDOFF"));
      // Only the verified socket can see this turn. A terminal failure must
      // interrupt the worker without polling the MCP server or waking Codex.
      await assert.rejects(access(path.join(codex,"thread_history_1.sqlite")),{code:"ENOENT"});
      await rpc("turn/start",{threadId,input:[{type:"text",text:"socket failure test",text_elements:[]}],effort:"high"});
      const live=await mock.waitFor(r=>r.path==="/worker/responses"&&r.userText.includes("socket_failure"),10000,"socket worker");
      for(let i=0;i<160 && !live.closed;i++)await delay(50);
      assert.equal(events.at(-1),"failed");
      assert.equal(live.closed,true);
      assert.equal(ownerCalls.length,11);
      await writeFile(arm,JSON.stringify({version:1,provider:"controller"}));
      const warm=await rpc("mcpServer/tool/call",{threadId,server:"broker",tool:"routes",arguments:{}});
      assert.equal(warm.structuredContent.parentDelivery,"fallback");
    } finally {
      ws?.terminate();
      if(proc&&proc.exitCode===null&&proc.signalCode===null){const exited=once(proc,"exit");proc.kill();const timer=setTimeout(()=>proc.kill("SIGKILL"),2200);await exited;clearTimeout(timer);}
      await mock.close();
      await rm(home,{recursive:true,force:true,maxRetries:4,retryDelay:60});
    }
  });
