import assert from "node:assert/strict";
import {readdir, readFile} from "node:fs/promises";
import test from "node:test";
import {parseWork} from "#shared/coordination/handoff";
import {schedule} from "#shared/coordination/schedule";
import {Reports} from "#shared/coordination/reports";

test("shared packages use no host APIs and resolve imports inside the shared layer",async()=>{
  const shared = new URL("../../shared/",import.meta.url);
  const paths = (await readdir(shared,{recursive:true})).filter(p=>p.endsWith(".ts"));
  assert.ok(paths.length>=5);
  for (const file of paths) {
    const content=await readFile(new URL(file,shared),"utf8");
    for (const [,dependency] of content.matchAll(/(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g)) {
      assert.ok(dependency.startsWith("node:") || (dependency.startsWith(".") &&
        new URL(dependency,new URL(file,shared)).href.startsWith(shared.href)),file+" "+dependency);
    }
    assert.doesNotMatch(content,/process\.env|CODEX_HOME|\.codex\//);
  }
});

test("a host can reserve a writer, review an edge and retrieve evidence without a Codex runtime",()=>{
  const tasks=parseWork([{name:"prepare",task:"change",owns:["lib"]},
    {name:"check",task:"validate",dependsOn:["prepare"]},{name:"revise",task:"edit",owns:["lib/a"]}]);
  const batch = [];
  for (const spec of tasks) batch.push({spec,batch,state:"queued",prepared:{cwd:process.cwd()}});
  const [first,dependent,writer]=batch;
  assert.equal(schedule(first,batch,0),"wait");
  assert.equal(schedule(first,batch,1),"start");
  first.state="opening";
  assert.equal(schedule(writer,batch,2),"wait");
  first.state="done";
  first.outcome="review";
  first.view={status:"completed"};
  assert.equal(schedule(dependent,batch,2),"wait");
  const reports=new Reports();
  assert.ok(reports.save("worker","review","evidence"));
  dependent.accepted=new Set([first]);
  assert.equal(schedule(dependent,batch,1),"start");
  first.view.status="interrupted";
  assert.equal(schedule(dependent,batch,2),"failed");
});
