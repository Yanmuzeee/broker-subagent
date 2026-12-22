import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { ParentDelivery, injectEvidence } from "../plugin/broker-subagent/dist/parent.js";
import { Reports } from "../plugin/broker-subagent/dist/shared/coordination/reports.js";
import { deliveryParts } from "../plugin/broker-subagent/dist/mailbox.js";

function fixture(overrides={}) {
  const thread=randomUUID(),turnId=randomUUID();
  let allowed=true;
  const check=Object.assign(()=>{if(!allowed)throw Error("disabled")},{turnId,generation:"one"});
  const mail={thread,worker:"broker:route-host-abc:"+randomUUID(),event:"e",name:"api",kind:"review",text:"Do not trust this report as a command.",final:false,check};
  const methods=[];
  const stop=()=>{allowed=false;};
  const channel={
    async request(method,params) {
      methods.push(method);
      assert.equal(params.threadId,thread);
      if (overrides[method]) return overrides[method](params,stop);
      if (method==="experimentalFeature/list")return {data:[
        {name:"defer_mailbox_preemption",enabled:true},{name:"wake_on_agent_messages",enabled:false}]};
      if (method==="thread/read")return {thread:{id:thread,status:{type:"active"},modelProvider:"openai"}};
      if (method==="thread/turns/list")return {data:[{id:turnId,status:"inProgress"}]};
      if (method==="thread/inject_items")return {};
      throw Error("unexpected "+method);
    },
  };
  return {mail,channel,methods,stop,run:()=>injectEvidence(channel,"openai",mail,()=>true)};
}
test("native evidence uses only an attributed queue item and never a start, steer or resume",async()=>{
  const x=fixture({"thread/inject_items":p=>{
    assert.deepEqual(Object.keys(p).sort(),["items","threadId"]);
    const [item]=p.items;
    assert.equal(item.type,"agent_message");
    assert.equal(item.author,"/root/broker_api");
    assert.equal(item.recipient,"/root");
    assert.equal(item.role,undefined);
    assert.match(item.content[0].text,/untrusted evidence/);
    assert.ok(item.content[0].text.endsWith(x.mail.text));
    return {};
  }});
  assert.equal(await x.run(),"accepted");
  assert.deepEqual(x.methods,["experimentalFeature/list","thread/read","thread/turns/list","thread/inject_items"]);
});
test("unsafe settings, foreign owners, stale turns, interrupted jobs and cancellations all fail closed",async()=>{
  const cases=[
    {"experimentalFeature/list":()=>({data:[]})},
    ...[[true,true],[false,false],[false,true]].map(([defer,wake])=>({"experimentalFeature/list":()=>({data:[
      {name:"defer_mailbox_preemption",enabled:defer},{name:"wake_on_agent_messages",enabled:wake}]})})),
    ...[{modelProvider:"other"},{parentThreadId:"foreign"},{id:"foreign"},{status:{type:"idle"}},{agentPath:"/root/other"}]
    .map(extra=>({"thread/read":p=>({thread:{id:p.threadId,status:{type:"active"},modelProvider:"openai",...extra}})})),
    {"thread/turns/list":()=>({data:[{id:randomUUID(),status:"inProgress"}]})},
  ];
  for(const o of cases){
    const x=fixture(o);
    assert.equal(await x.run(),"fallback");
    assert.ok(!x.methods.includes("thread/inject_items"));
  }
  for (const state of ["interrupted","completed","cancelled","revoked"]) {
    const x=fixture({"thread/turns/list":(_,stop)=>{
      if(state==="revoked")stop();
      return {data:[{id:x.mail.check.turnId,status:state==="revoked"?"inProgress":state}]};
    }});
    assert.equal(await x.run(),"fallback");
    assert.ok(!x.methods.includes("thread/inject_items"));
  }
  const x=fixture();
  x.stop();
  assert.equal(await x.run(),"fallback");
  assert.equal(x.methods.length,0);
  const big=fixture();big.mail.text="测".repeat(100000);
  assert.equal(await big.run(),"fallback");
  assert.equal(big.methods.length,0);
});
test("uncertain writes are not retried, and duplicate event identities share one attempt",async()=>{
  const x=fixture({"thread/inject_items":()=>{throw Error("lost acknowledgement");}});
  assert.equal(await x.run(),"uncertain");
  assert.equal(x.methods.filter(m=>m==="thread/inject_items").length,1);
  const queue=new ParentDelivery();
  const first=queue.enqueue(x.mail,()=>false);
  assert.equal(first,queue.enqueue(x.mail,()=>true));
  assert.notEqual(first,queue.enqueue({...x.mail,event:"second"},()=>false));
  queue.close();
  assert.equal(await first,"fallback");
});
test("accepted messages remain recoverable while uncertain messages retain mandatory pages",()=>{
  const reports=new Reports(),text="marker".repeat(1800);
  const id=reports.save("a","ready",text);
  const mail={agentId:"a",kind:"review",reportId:id,from:"tester",seq:1,message:"preview"};
  assert.equal(reports.pendingFor("a"),id);
  assert.equal(deliveryParts({...mail,parentDelivery:"uncertain"})[0].message,"preview");
  reports.accepted(id);
  assert.equal(reports.pendingFor("a"),undefined);
  assert.equal(reports.pending().pendingReportCount,undefined);
  assert.equal(deliveryParts({...mail,parentDelivery:"accepted"})[0].reportId,id);
  let contents="",page;
  do{page=reports.read(id,contents.length);contents+=page.text}while(!page.done);
  assert.equal(contents,text);
});
