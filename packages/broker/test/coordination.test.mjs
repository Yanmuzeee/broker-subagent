import assert from "node:assert/strict";
import test from "node:test";
import {tmpdir} from "node:os";
import path from "node:path";
import {mkdtemp,rm} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import {Teams} from "../plugin/broker-subagent/dist/teams.js";
import {Mailbox} from "../plugin/broker-subagent/dist/mailbox.js";
import {RuntimeEvents} from "../plugin/broker-subagent/dist/runtime-events.js";

async function scenario(run) {
  const dir=await mkdtemp(path.join(tmpdir(),"broker-coordination-"));
  const old=process.env.HOME, profile=process.env.USERPROFILE;
  process.env.HOME=process.env.USERPROFILE=dir;
  const jobs=new Map(),calls=[],route={id:"fixture",model:"mock",provider:"local",envHttpHeaders:{}};
  function start(text,port,agentId="broker:synthetic:w"+calls.length) {
    const view={route:route.id,model:route.model,provider:route.provider,status:"running",agentId};
    const job={text,port,view,notices:0,finish(output="done"){port.update({...view,status:"completed",output})}};
    port.bind(view,dir);
    port.registerNotice(()=>{job.notices++});
    calls.push(job);
    jobs.set(agentId,job);
    return view;
  }
  const stub={config:{dataDir:dir,routes:[route]},freeSlots:8,
    prepare:async(d,items)=>items.map(()=>({cwd:dir,route,runtimeId:"synthetic",start:async(text,port)=>start(text,port)})),
    send:async(id,text,host,port)=>start(text,port,id)};
  const teams=new Teams(stub,{}),dispatch={cwd:dir,check(){}};
  const spawn=async args=>teams.reply("x",await teams.spawn("x",dispatch,args));
  const msg=(a,kind,message,to="parent",key)=>jobs.get(a.agentId).port.message({kind,message,to},key);
  try {await run({teams,spawn,msg,calls,dispatch});}
  finally {teams.close();await delay(40);if(old) process.env.HOME=old;else delete process.env.HOME;if(profile) process.env.USERPROFILE=profile;else delete process.env.USERPROFILE;await rm(dir,{recursive:true,force:true});}
}

test("a completed blocker holds downstream work, releases one edge and can be corrected in place",()=>scenario(async({teams,spawn,msg,calls,dispatch})=>{
  const [a]=(await spawn({tasks:[
    {name:"api",task:"implement"},{name:"layout",task:"layout",dependsOn:["api"]},
    {name:"test",task:"check",dependsOn:["api"]},{name:"free",task:"independent"}]})).agents;
  msg(a,"blocker","missing decision");
  calls[0].finish("blocked");await delay(5);
  assert.equal(calls.length,2);
  const waiting=await teams.wait("x",{},{waitForAll:true});
  assert.equal(waiting.reason,"review");
  assert.equal(waiting.review[0].outcome,"blocked");
  await assert.rejects(teams.release("foreign",{agentId:a.agentId,targets:["layout"]},undefined,dispatch.check));
  await teams.release("x",{agentId:a.agentId,targets:["layout"]},undefined,dispatch.check);
  assert.equal(calls.length,3);
  assert.match(calls[2].text,/^layout/);
  await teams.send("x",{agentId:a.agentId,message:"correct it"},undefined,dispatch.check,[]);
  assert.equal(calls[3].view.agentId,a.agentId);
  calls[3].finish("fixed");await delay(5);
  assert.equal(calls.length,5);
  assert.match(calls[4].text,/fixed/);
}));

test("critical review and partial outcomes require explicit release, resolved blockers clear",()=>scenario(async({teams,spawn,msg,calls})=>{
  for (const kind of ["partial","review","resolved"]) {
    const {agents:[a]}=await spawn({tasks:[{task:"patch",name:kind,requireReview:kind==="review"},
      {name:kind+"next",task:"dependent",dependsOn:[kind]}]});
    if(kind==="partial")msg(a,"partial","not complete");
    if(kind==="resolved"){msg(a,"blocker","question");msg(a,"resolved","answer");}
    calls.at(-1).finish();
    await delay(5);
    const j=teams.list("x").agents.find(j=>j.name===kind+"next");
    assert.equal(j.status,kind==="resolved"?"running":"queued");
  }
}));

test("call IDs preserve rollback order, parallel snapshots never consume a wakeup",()=>scenario(async({teams,spawn,msg})=>{
  const a=await spawn({task:"work"});
  const waiting=teams.wait("x",{},{});
  await delay(5);
  msg(a,"interface","v1","parent","a");
  msg(a,"interface","v2","parent","b");
  msg(a,"interface","v1","parent","c");
  assert.match(msg(a,"interface","v1","parent","c"),/Already/);
  const list=teams.reply("x",teams.list("x"),false);
  assert.deepEqual(list.updates.map(m=>m.message),["v1","v2","v1"]);
  const delivery=teams.reply("x",await waiting);
  assert.equal(delivery.reason,"message");
  assert.deepEqual(delivery.updates,list.updates);
  assert.equal(teams.reply("x",{}).updates,undefined);
}));

test("a full team burst preserves blockers and reports any overflow",()=>{
  const box=new Mailbox("");
  for(let i=0;i<8;i++) for(let j=0;j<12;j++)
    box.post({agentId:"a"+i,from:"w",kind:j?"finding":"blocker",message:"x".repeat(900)},false);
  const all=[];
  do {all.push(...box.read(true).updates);} while(box.messages.length);
  assert.equal(all.length,96);
  assert.equal(all.filter(m=>m.kind==="blocker").length,8);
  for(let j=0;j<1088;j++)box.post({agentId:"agent",from:"w",kind:j?"finding":"blocker",message:"x"},false);
  const result=box.read(true);
  assert.equal(result.omittedUpdates,64);
  assert.equal(result.updates[0].kind,"blocker");
});

test("roles, project and goal briefs stay isolated, peer mail wakes only the active assignment",()=>scenario(async({spawn,calls,msg})=>{
  const {agents:[a,b]}=await spawn({scope:"one",context:"goal-marker",projectContext:"stable-marker",tasks:[
    {name:"api",role:"implementer",task:"x",owns:["api"]},{name:"review",role:"reviewer",task:"y"}]});
  msg(a,"interface","new contract","review");
  assert.equal(calls[1].notices,1);
  assert.match(msg(b,"inbox",""),/Untrusted peer evidence/);
  assert.doesNotMatch(msg(b,"inbox",""),/new contract/);
  calls[0].finish();calls[1].finish();
  const next=await spawn({name:"api",task:"new",scope:"one",reuse:false});
  assert.notEqual(next.agentId,a.agentId);
  assert.doesNotMatch(calls.at(-1).text,/goal-marker/);
  assert.match(calls.at(-1).text,/stable-marker/);
  calls.at(-1).finish();
  const changed=await spawn({name:"api",task:"new",owns:["ui"],scope:"two"});
  assert.notEqual(changed.agentId,a.agentId);
  assert.doesNotMatch(calls.at(-1).text,/goal-marker/);
  await assert.rejects(spawn({task:"write",role:"reviewer",owns:["test"]}));
}));

test("only the same goal shares versioned interface evidence between batches",()=>scenario(async({spawn,calls,msg})=>{
  const a=await spawn({name:"api",scope:"v1",task:"a"});
  msg(a,"interface","CONTRACT_MARKER");
  const b=await spawn({name:"ui",scope:"v1",task:"b"});
  assert.match(calls[1].text,/CONTRACT_MARKER/);
  msg(b,"finding","issue","api");
  assert.match(msg(a,"inbox",""),/issue/);
  const c=await spawn({name:"docs",scope:"v2",task:"describe"});
  assert.doesNotMatch(calls[2].text,/CONTRACT_MARKER/);
  assert.throws(()=>msg(c,"finding","unrelated","api"),/No such/);
}));

test("edits beyond the declared paths trigger controller review",()=>scenario(async({spawn,calls,teams})=>{
  const {agents:[a]}=await spawn({tasks:[{task:"patch",name:"one",owns:["src/a"]},{name:"two",task:"follow",dependsOn:["one"]}]});
  const job=calls[0];
  job.port.update({...job.view,observation:{files:["src/b"],checks:[],reads:[],commands:0,searches:0}});
  job.finish();
  const result=await teams.wait("x",{},{});
  assert.equal(result.reason,"review");
  assert.equal(result.review[0].agentId,a.agentId);
  assert.deepEqual(result.review[0].editsOutsideOwnership,["src/b"]);
  assert.equal(calls.length,1);
}));

test("typed reports take precedence, survive 350-character wrappers and do not leak to other controllers",()=>scenario(async({teams,spawn,msg,calls})=>{
  const a=await spawn({task:"audit"});
  const report="critical "+"x".repeat(1132)+" KEY DECISION";
  calls[0].port.update({...calls[0].view,progress:"Read 36 files"},true);
  msg(a,"review",report);
  const first=teams.reply("x",await teams.wait("x",{},{}));
  assert.ok(first.updates.every(u=>u.kind==="review"));
  assert.equal(first.updates.map(u=>u.message.slice(0,350)).join(""),report);
  assert.equal(first.agents[0].lastReport.message,report);
  const reportId=first.updates[0].reportId;
  assert.equal(teams.readReport("x",{reportId}).text,report);
  assert.throws(()=>teams.readReport("other",{reportId}),{code:"report_unavailable"});
  assert.throws(()=>teams.readReport("",{reportId}),{code:"wrong_team"});
  calls[0].port.update({...calls[0].view,progress:"Read 50 files"},true);
  assert.equal(teams.reply("x",{}).updates,undefined);
  const note="A new conclusion, verified by tests.";
  calls[0].port.update({...calls[0].view,progress:note+" · 57 commands"},true,note);
  const latest=teams.reply("x",await teams.wait("x",{},{}));
  assert.equal(latest.updates[0].message,note);
  assert.equal(latest.agents[0].lastReport.kind,"commentary");
}));

test("a long interim review stays available even after a brief final message",()=>scenario(async({teams,spawn,calls,dispatch,msg})=>{
  const {agents:[a]}=await spawn({tasks:[{name:"reviewer",task:"audit"},{name:"writer",task:"work",dependsOn:["reviewer"]}]});
  const report="before "+"界".repeat(4500)+" KEY DECISION";
  msg(a,"review",report);
  calls[0].finish("see review");
  const result=teams.reply("x",await teams.wait("x",{},{}));
  assert.equal(result.pendingReportCount,1);
  const args={agentId:a.agentId,targets:["writer"]};
  await assert.rejects(teams.release("x",args,undefined,dispatch.check),{code:"report_incomplete"});
  let body="",page;
  do {
    page=teams.readReport("x",{});
    body+=page.text;
  } while(!page.done);
  assert.equal(body,report);
  await teams.release("x",args,undefined,dispatch.check);
  assert.equal(calls.length,2);
}));

test("a 9435-character final answer survives a four-agent wait and remains readable after reuse",()=>scenario(async({teams,spawn,calls,dispatch})=>{
  const {agents}=await spawn({tasks:["a","b","c","d"].map(name=>({name,task:"inspect"}))});
  const body="x".repeat(9431)+"TAIL";
  calls[0].finish(body);
  const result=teams.reply("x",await teams.wait("x",{},{}));
  assert.equal(result.agents[0].output,body);
  const id=result.agents[0].reportId;
  assert.equal(result.pendingReports[0].reportId,id);
  assert.match(result.updates[0].message.slice(0,350),/read_report/);
  await teams.send("x",{agentId:agents[0].agentId,message:"next"},undefined,dispatch.check,[]);
  calls.at(-1).finish("second");
  let all="";
  while(teams.reply("x",{},false).pendingReports)all+=teams.readReport("x",{}).text;
  assert.equal(all,body);
}));

test("redaction precedes paging and incomplete pages cannot release review gates",()=>scenario(async({teams,spawn,calls,dispatch})=>{
  const {agents:[one]}=await spawn({tasks:[{name:"a",task:"audit",requireReview:true},{name:"b",task:"work",dependsOn:["a"]}]});
  calls[0].finish("x".repeat(4082)+" password=DO_NOT_RELAY\n"+"y".repeat(27000)+"TAIL");
  const result=teams.reply("x",await teams.wait("x",{},{waitForAll:true}));
  const args={agentId:one.agentId,targets:["b"]};
  assert.ok(result.review[0].truncated);
  const reportId=result.review[0].reportId;
  const first=teams.readReport("x",{reportId});
  await assert.rejects(teams.release("x",args,undefined,dispatch.check),{code:"report_incomplete"});
  let all=first.text;
  while(teams.reply("x",{},false).pendingReports)all+=teams.readReport("x",{}).text;
  assert.doesNotMatch(all,/DO_NOT_RELAY/);
  assert.ok(all.endsWith("TAIL"));
  await teams.release("x",args,undefined,dispatch.check);
  assert.equal(calls.length,2);
}));

test("terminal cleanup rejects unrelated handles, complex shells and long-lived tasks",async()=>{
  const events=new RuntimeEvents(600000,true);
  const data=["pytest","sleep 12","pytest && sleep 1","python train.py","node --test --watch","sleep 10"]
    .map((command,i)=>({command,processId:String(i),itemId:String(i)}));
  for (const t of data.slice(0,5)) events.observe("item/started",{item:{type:"commandExecution",id:t.itemId,command:t.command}});
  const stops=[];
  const request=async(method,p)=>{if(method.endsWith("/list"))return {data};
    stops.push(p.processId);return {terminated:true}};
  assert.deepEqual(await events.cleanup("thread",request,false,()=>true),{stopped:2,retained:4});
  assert.deepEqual(stops,["0","1"]);
  assert.equal(await events.unload("thread",request,()=>true),false);
  assert.equal(await events.unload("thread",async m=>m.endsWith("/list")?{data:[]}:{status:"unsubscribed"},()=>true),true);
  assert.equal(await events.unload("thread",request,()=>false),false);
  events.observe("item/started",{item:{type:"contextCompaction",id:"c"}});
  assert.ok(events.health.compacting);
  for(let i=0;i<2;i++)events.observe("item/completed",{item:{type:"contextCompaction",id:"c"}});
  assert.equal(events.health.compactions,1);
});

test("full briefs and dependency tails survive dispatch, oversized results wait for a reviewed brief",()=>scenario(async({spawn,calls,teams,dispatch})=>{
  const context="x".repeat(11990)+"END_BRIEF";
  const args={context,tasks:[{name:"spec",task:"spec"},{name:"down",task:"use",dependsOn:["spec"]}]};
  await spawn(args);
  assert.match(calls[0].text,/END_BRIEF/);
  calls[0].finish("x".repeat(15000)+"TAIL");
  await delay(10);
  assert.match(calls[1].text,/TAIL/);
  calls[1].finish();
  await teams.flushParent("x");
  const {agents:[a]}=await spawn({...args,scope:"large"});
  calls[2].finish("x".repeat(34000)+"BIG_TAIL");
  await delay(10);
  assert.equal(calls.length,3);
  const result=teams.waitReply("x",await teams.wait("x",{},{waitForAll:true}),{});
  assert.equal(result.review[0].needsBrief,true);
  const edge={agentId:a.agentId,targets:["down"]};
  await assert.rejects(teams.release("x",edge,undefined,dispatch.check),{code:"report_incomplete"});
  while (teams.reply("x",{},false).pendingReports) teams.readReport("x",{});
  await assert.rejects(teams.release("x",edge,undefined,dispatch.check),/reviewed handoff/);
  await teams.release("x",{...edge,handoff:"Reviewed BIG_TAIL password=DO_NOT_SHARE"},undefined,dispatch.check);
  assert.equal(calls.length,4);
  assert.match(calls[3].text,/Reviewed BIG_TAIL/);
  assert.doesNotMatch(calls[3].text,/DO_NOT_SHARE/);
}));

test("team-wide wait includes a new independent batch, and an active blocker breaks a default all-wait",()=>scenario(async({spawn,calls,teams,msg})=>{
  const a=await spawn({name:"first",task:"run"});
  const waiting=teams.wait("x",{},{waitForAll:true});
  await delay(5);
  const b=await spawn({name:"other",task:"plot",scope:"chart"});
  calls[0].finish();
  await delay(8);
  msg(b,"blocker","need decision");
  const result=await waiting;
  assert.equal(result.reason,"message");
  assert.deepEqual(result.agents.map(w=>w.agentId),[a.agentId,b.agentId]);
  calls[1].finish();
}));

test("a newer controller correction follows earlier peer mail and stale peers cannot alter the next assignment",()=>scenario(async({spawn,calls,teams,msg,dispatch})=>{
  const {agents:[a,b]}=await spawn({tasks:[{name:"author",task:"edit"},{name:"peer",task:"review"}]});
  const update=message=>teams.send("x",{agentId:a.agentId,message},undefined,dispatch.check,[]);
  msg(b,"interface","old evidence","author");
  await update("current correction");
  msg(b,"finding","second peer","author");
  const inbox=msg(a,"inbox","");
  assert.match(inbox,/old evidence.*\n.*current correction.*\n.*second peer/);
  msg(b,"finding","stale peer","author");
  await update("new assignment");
  calls[0].finish();
  await delay(10);
  assert.match(calls[2].text,/new assignment/);
  assert.doesNotMatch(calls[2].text,/stale peer/);
  assert.throws(()=>calls[0].port.message({to:"parent",kind:"inbox",message:""}),/active assignment/);
  assert.ok(teams.reply("x",{}).updates.some(m=>m.kind==="undelivered"));
}));

test("file contention does not pin a ready predecessor, downstream keeps its original result",()=>scenario(async({spawn,calls,teams,dispatch})=>{
  const {agents:[a]}=await spawn({tasks:[{name:"spec",task:"one",owns:["spec"]},{name:"writer",task:"two",owns:["shared"],dependsOn:["spec"]}]});
  await spawn({name:"other",scope:"other",task:"hold",owns:["shared"]});
  calls[0].finish("original result");
  await delay(8);
  assert.equal(teams.snapshot("x",{}).agents.find(a=>a.name==="writer").stage,"waiting_for_files");
  await teams.send("x",{agentId:a.agentId,message:"new goal"},undefined,dispatch.check,[]);
  calls[2].finish("replacement result");
  calls[1].finish();
  await delay(10);
  assert.match(calls[3].text,/original result/);
  assert.doesNotMatch(calls[3].text,/replacement result/);
}));

test("dropped tool response keeps its recovery pointer until the transport confirms it",()=>scenario(async({spawn,calls,teams})=>{
  await spawn({task:"verify"});
  calls[0].finish("handoff");
  const pending=[];
  const result=teams.waitReply("x",await teams.wait("x",{},{}),{},f=>pending.push(f));
  assert.equal(result.updates[0].message,"handoff");
  assert.equal(teams.snapshot("x",{}).agents[0].unreadResult,true);
  assert.equal(pending.length,1);
  pending[0]();
  assert.equal(teams.snapshot("x",{}).agents.length,0);
}));
