import assert from "node:assert/strict";
import test from "node:test";
import { chmod, copyFile, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { tmpdir } from "node:os";
import { Teams } from "../plugin/broker-subagent/dist/teams.js";
import { TeamHistory } from "../plugin/broker-subagent/dist/history.js";

const hash=x=>createHash("sha256").update(x).digest("hex");
const sample={ agentId:"broker:test-host-0123456789012345:agent", name:"parser", named:true,
  cwd:path.resolve("test"), owns:["src/parser.ts"], dependsOn:["spec"], route:"test",model:"test",provider:"local",
  status:"interrupted",progress:"one check done",updatedAt:12345 };
test("team records are private, atomic and bound to both conversation and agent",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"team-index-"));
  try {
    const index=new TeamHistory(dir);
    const file=(session,agent=sample.agentId)=>path.join(dir,"teams",hash(session),hash(agent)+".json");
    assert.deepEqual(index.list("one"),[]);
    index.save("one",sample);
    const fresh=new TeamHistory(dir);
    assert.deepEqual(fresh.get("one",sample.agentId),sample);
    assert.deepEqual(fresh.list("two"),[]);
    const alt={...sample,agentId:sample.agentId+"2",updatedAt:12346};
    fresh.save("two",alt);
    await copyFile(file("one"),file("two"));
    assert.deepEqual(fresh.list("two"),[alt]);
    await copyFile(file("one"),file("one",alt.agentId));
    assert.deepEqual(fresh.list("one"),[sample]);
    if(process.platform!=="win32"){
      assert.equal((await stat(file("one"))).mode&0o777,0o600);
      assert.equal((await stat(path.dirname(file("one")))).mode&0o777,0o700);
      await chmod(file("one"),0o644);
      assert.deepEqual(fresh.list("one"),[]);
      await unlink(file("one"));
      await symlink(file("one",alt.agentId),file("one"));
      assert.deepEqual(fresh.list("one"),[]);
    }
    fresh.save("one",sample);
    await writeFile(file("one",alt.agentId),"{bad");
    assert.deepEqual(fresh.list("one"),[sample]);
    assert.doesNotMatch(await readFile(file("one"),"utf8"),/task|sandbox|credential|inbox|permission/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("history is paginated, newest first, without opening a worker runtime",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"team-pages-"));
  const teams=new Teams({config:{dataDir:dir,routes:[]}}, {});
  try {
    const index=new TeamHistory(dir);
    for(let i=0;i<33;i++) {
      index.save("one",{...sample,agentId:sample.agentId+i,updatedAt:i});
    }
    const all=[];
    let offset;
    do {
      const page=teams.list("one",offset);
      assert.ok(page.agents.length<=16);
      all.push(...page.agents);
      offset=page.nextOffset;
    } while(offset!==undefined);
    assert.equal(all.length,33);
    assert.equal(new Set(all.map(x=>x.agentId)).size,33);
    assert.deepEqual(all.map(x=>x.updatedAt),Array.from({length:33},(_,i)=>32-i));
    assert.ok(all.every(x=>x.restored && x.progress==="one check done"));
    assert.deepEqual(teams.list("two").agents,[]);
    assert.deepEqual(teams.list("").agents,[]);
    assert.throws(()=>teams.list("one",-1),{code:"invalid_input"});
  } finally { teams.close();await rm(dir,{recursive:true,force:true}); }
});

test("a late receipt cannot hide the next unread result and listing never launches workers",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"broker-unread-"));
  try {
    const registry=new TeamHistory(dir);
    const record={...sample,status:"completed",resultKey:"1".repeat(36)};
    registry.save("one",record);
    const fresh=new Teams({config:{dataDir:dir,routes:[]}}, {});
    assert.equal(fresh.snapshot("one",{}).agents[0].unreadResult,true);
    assert.equal(fresh.snapshot("two",{}).agents.length,0);
    registry.acknowledge("one",record.agentId,record.resultKey);
    assert.equal(fresh.snapshot("one",{}).agents.length,0);
    registry.save("one",{...record,resultKey:"2".repeat(36)});
    registry.acknowledge("one",record.agentId,record.resultKey);
    assert.equal(fresh.snapshot("one",{}).agents[0].unreadResult,true);
    fresh.close();
  } finally {await rm(dir,{recursive:true,force:true});}
});
