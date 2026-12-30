import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { TurnWatch, TurnSource } from "../plugin/broker-subagent/dist/turn-watch.js";

function monitor() {
  let status, active = true;
  const events = [];
  const watch = new TurnWatch({read:async()=>status, close:()=>events.push("close")},
    ()=>active, ()=>events.push(watch.stopped ? "stop" : watch.holding ? "hold" : "continue"),
    ()=>events.push("retire"));
  return {watch, events, detach(){ active = false; }, async tick(value) {
    status = value;
    await watch.refresh();
  }};
}

test("no deadline for unobservable hosts, long active turns or confirmed normal completion",async()=>{
  const {tick,watch,events} = monitor();
  await tick(undefined);
  await tick(undefined);
  await tick("inProgress");
  await tick("inProgress");
  assert.deepEqual(events,[]);
  await tick("completed");
  await tick("failed");
  assert.deepEqual(events,["close","retire"]);
  assert.equal(watch.stopped,false);
});

test("a lost status holds without a deadline, recovers, and a real failure still latches",async()=>{
  // No injected clock: advance the ambient clock so a timer-based stop would fail.
  const wall=performance.now;
  let now=0;
  performance.now=()=>now;
  const {tick,events,watch}=monitor();
  try {
    await tick("inProgress");
    await tick(undefined);
    assert.equal(watch.holding,true);
    for (let minute=0;minute<5;minute++) {
      now+=60_000;
      await tick(undefined);
      assert.equal(watch.holding,true);
      assert.equal(watch.stopped,false);
    }
    assert.deepEqual(events,["hold"]);
    await tick("inProgress");
    assert.equal(watch.holding,false);
    assert.equal(watch.stopped,false);
    await tick("failed");
    assert.equal(watch.stopped,true);
    assert.deepEqual(events,["hold","continue","close","retire","stop"]);
  } finally {
    performance.now=wall;
  }
});

test("terminal failure or interruption latches on the original turn only",async()=>{
  for (const terminal of ["failed","interrupted"]) {
    const old=monitor(), current=monitor();
    await current.tick("inProgress");
    await old.tick(terminal);
    assert.equal(old.watch.stopped,true);
    assert.equal(current.watch.stopped,false);
    current.detach();
    await current.tick(terminal);
    assert.deepEqual(current.events,["close","retire"]);
  }
});

test("only the matching turn counts, and a stale history row cannot hide a lost control channel", async t=>{
  const home=await mkdtemp(path.join(tmpdir(),"broker-watch-"));
  const previous=process.env.CODEX_HOME;
  process.env.CODEX_HOME=home;
  const thread=randomUUID(), turn=randomUUID();
  const file=path.join(home,"thread_history_1.sqlite");
  const db=new DatabaseSync(file);
  t.after(async()=>{
    db.close();
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME=previous;
    await rm(home,{recursive:true,force:true,maxRetries:5});
  });
  db.exec("CREATE TABLE thread_turns(thread_id TEXT, turn_id TEXT, status TEXT, PRIMARY KEY(thread_id,turn_id))");
  const row=db.prepare("INSERT INTO thread_turns VALUES(?,?,?)");
  row.run(randomUUID(),turn,"failed");
  row.run(thread,randomUUID(),"interrupted");
  const fallback=new TurnSource(thread,turn,async()=>undefined);
  assert.equal(await fallback.read(),undefined);
  row.run(thread,turn,"inProgress");
  assert.equal(await fallback.read(),"inProgress");
  let connected=true, calls=0;
  const live=new TurnSource(thread,turn,async()=>({
    close(){},
    async request(method,params) {
      assert.equal(method,"thread/turns/list");
      assert.equal(params.threadId,thread);
      assert.equal(params.itemsView,"notLoaded");
      calls++;
      if (!connected) throw Error("connection lost");
      return {data:[{id:randomUUID(),status:"failed"},{id:turn,status:"inProgress"}]};
    }
  }));
  assert.equal(await live.read(),"inProgress");
  connected=false;
  assert.equal(await live.read(),undefined);
  assert.equal(calls,2);
  db.prepare("UPDATE thread_turns SET status='failed' WHERE thread_id=? AND turn_id=?").run(thread,turn);
  assert.equal(await live.read(),"failed");
  assert.equal(await fallback.read(),"failed");
  live.close();
  fallback.close();
});

test("an unloaded interrupted turn without a completion time is not terminal",async()=>{
  const home=await mkdtemp(path.join(tmpdir(),"broker-watch-"));
  const previous=process.env.CODEX_HOME;
  process.env.CODEX_HOME=home;
  const thread=randomUUID(), turn=randomUUID();
  let status="interrupted", completedAt=null;
  const source=new TurnSource(thread,turn,async()=>({
    close(){},
    async request(method,params) {
      assert.equal(params.threadId,thread);
      assert.equal(method,"thread/turns/list");
      assert.equal(params.itemsView,"notLoaded");
      return {data:[
        {id:randomUUID(),status:"failed",completedAt:1},
        {id:turn,status,completedAt},
      ]};
    }
  }));
  try {
    assert.equal(await source.read(),undefined);
    status="inProgress";
    assert.equal(await source.read(),"inProgress");
    status="interrupted";
    assert.equal(await source.read(),undefined);
    completedAt=Date.now();
    assert.equal(await source.read(),"interrupted");
  } finally {
    source.close();
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME=previous;
    await rm(home,{recursive:true,force:true,maxRetries:5});
  }
});

test("an in-flight read is shared by parallel promotions and ignored after teardown",async()=>{
  let resolve, calls=0, changes=0;
  const read=()=>{calls++; return new Promise(r=>{resolve=r;});};
  const watch=new TurnWatch({read,close(){}},()=>true,()=>changes++,()=>{});
  const all=Promise.all(Array.from({length:12},()=>watch.refresh()));
  assert.equal(calls,1);
  watch.close();
  resolve("failed");
  await all;
  assert.equal(changes,0);
});
