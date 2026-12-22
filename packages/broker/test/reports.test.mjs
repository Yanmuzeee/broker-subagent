import test from "node:test";
import assert from "node:assert/strict";
import {Reports} from "../plugin/broker-subagent/dist/shared/coordination/reports.js";
import {deliveryParts} from "../plugin/broker-subagent/dist/mailbox.js";

test("short Code Mode previews preserve all parts, ordering and complete Unicode scalars",()=>{
  for(const length of [319,320,321,350,380,912,1157,1238,1500]) {
    const message="x".repeat(319)+"🧪".repeat(590)+"Z";
    const body=message.slice(0,length-1).toWellFormed()+"!";
    const parts=deliveryParts({from:"test",seq:4,agentId:"agent",kind:"finding",message:body});
    assert.ok(parts.every(p=>p.message.isWellFormed() && p.message.length<=320 && p.seq===4));
    assert.equal(parts.map(p=>p.message.slice(0,350)).join(""),body);
    if(length>320) assert.ok(parts.every((p,i)=>p.part===i+1 && p.parts===parts.length));
  }
});

test("sequential reads cover a whole report even after isolated tail reads and retries",()=>{
  const book=new Reports();
  const first="a".repeat(4095)+"🥇"+"b".repeat(25000)+"TAIL";
  const id=book.save("one","ready",first);
  const second=book.save("one","ready","z".repeat(5100));
  assert.notEqual(id,second);
  assert.equal(book.read(id,first.length-4).text,"TAIL");
  assert.equal(book.needsRead(id),true);
  for(const invalid of [4096,-1,5.5,first.length,"10"])assert.throws(()=>book.read(id,invalid));
  assert.throws(()=>new Reports().read(id,0),{code:"report_unavailable"});
  const firstPage=book.read(undefined,undefined);
  assert.equal(firstPage.nextOffset,4095);
  assert.equal(book.read(id,0).text,firstPage.text);
  let text=firstPage.text;
  while(book.needsRead(id)){
    const page=book.read(undefined,undefined);
    assert.equal(page.offset,text.length);
    assert.equal(page.reportId,id);
    assert.ok(page.text.isWellFormed());
    text+=page.text;
  }
  assert.equal(text,first);
  assert.equal(book.pending().pendingReportCount,1);
  assert.equal(book.read(undefined,undefined).reportId,second);
  assert.equal(book.read(undefined,undefined).done,true);
  assert.equal(book.pending().pendingReports,undefined);
});

test("report pages respect the serialized UTF-8 budget even with CJK, emoji and JSON escapes",()=>{
  const text='关键结论🧪"\\\n\u0001'.repeat(2500);
  const book=new Reports();
  const id=book.save("one","review",text);
  let all="";
  while(book.needsRead(id)) {
    const page=book.read(undefined,undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(page))<8000);
    assert.ok(page.text.isWellFormed());
    all+=page.text;
  }
  assert.equal(all,text);
});

test("equal text on a reused agent has independent receipts and stable recovery within its assignment",()=>{
  const reports=new Reports();
  const text="i".repeat(5200);
  const old=reports.save("a","ready",text,"run1");
  reports.accepted(old);
  const fresh=reports.save("a","ready",text,"run2");
  assert.notEqual(fresh,old);
  assert.equal(fresh,new Reports().save("a","ready",text,"run2"));
  assert.equal(reports.pendingFor("a"),fresh);
  assert.equal(reports.wasAccepted(fresh),false);
  reports.read(fresh,4096);
  assert.equal(reports.readCompletely(fresh),false);
  reports.read(fresh,0);reports.read(fresh,4096);
  assert.equal(reports.readCompletely(fresh),true);
});

test("transport receipts run after successful writes only, including a wrapped task",async()=>{
  const {JsonLinePeer}=await import("../plugin/broker-subagent/dist/jsonrpc.js");
  const {PassThrough,Writable}=await import("node:stream");
  const {once}=await import("node:events");
  for(const error of [false,true]){
    const input=new PassThrough();
    let complete;
    const output=new Writable({write(chunk,encoding,callback){complete=callback;}});
    const peer=new JsonLinePeer(input,output);
    const committed=[];
    peer.setRequestHandler(async(method,params,id)=>{
      const result=peer.afterFlush({value:id},()=>committed.push(id));
      return id===1 ? result : {status:"completed",result};
    });
    peer.start();
    input.write(JSON.stringify([1,2].map(id=>({jsonrpc:"2.0",id,method:"test"})))+"\n");
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(committed,[]);
    const close=error ? once(peer,"close") : Promise.resolve();
    complete(error ? new Error("transport lost") : undefined);
    await close;
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(committed,error?[]:[1,2]);
    input.end(); output.end(); peer.close();
  }
});
