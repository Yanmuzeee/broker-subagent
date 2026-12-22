import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { TurnProgress } from "../plugin/broker-subagent/dist/progress.js";

const cwd = path.resolve("test");
const command = (id, command, extra = {}) => ({
  id, type: "commandExecution", command, status: "completed", exitCode: 0, ...extra,
});

test("progress uses Codex's plan and command actions without copying queries, content, hidden paths or logs", () => {
  const p = new TurnProgress(cwd);
  assert.equal(p.item({type:"reasoning",id:"r",summary:["PRIVATE"]}, true), undefined);
  assert.deepEqual(p.snapshot(true), {});
  assert.equal(p.plan([{status:"completed",step:"PRIVATE"},{status:"inProgress",step:"PRIVATE"}]),true);
  assert.equal(p.plan([{status:"completed"},{status:"inProgress"}]),undefined);
  const read = command("read", "PRIVATE", {
    commandActions: [
      {type:"search",query:"PRIVATE"},
      ...["src/app.ts",path.join(cwd,"src","api.ts"),"../PRIVATE",".env.PRIVATE",
        "file:///PRIVATE","credentials.json","unsafe\nPRIVATE"].map(path=>({type:"read",path,command:"PRIVATE"})),
    ],
    aggregatedOutput: "PRIVATE",
  });
  assert.equal(p.item(read,false), false);
  assert.equal(p.snapshot(true).stage,"exploring");
  assert.match(p.snapshot(true).progress,/Reading/);
  assert.equal(p.item(read,true), false);
  assert.equal(p.item(read,true), undefined);
  const s = p.snapshot(true);
  assert.doesNotMatch(JSON.stringify(s),/\p{Script=Han}/u);
  assert.equal(s.observation.plan,"1/2");
  assert.match(s.progress,/Plan 1\/2/);
  assert.match(s.progress,/Read .*app\.ts.*api\.ts/);
  assert.match(s.progress,/1 search/);
  assert.match(s.progress,/1 command/);
  assert.doesNotMatch(JSON.stringify(s),/PRIVATE|credentials|\.env/);
});

test("only applied changes count and parallel operations keep their own stage", () => {
  const p = new TurnProgress(cwd);
  const edit = {type:"fileChange",id:"edit",changes:[{path:"api.ts",diff:"PRIVATE"}]};
  p.item(edit,false);
  assert.equal(p.snapshot(true).stage,"editing");
  assert.match(p.snapshot(true).progress,/Editing api.ts/);
  p.item(command("tests","/bin/bash -lc 'npm test'"),false);
  assert.equal(p.snapshot(true).stage,"testing");
  p.item(command("tests","/bin/bash -lc 'npm test'"),true);
  assert.equal(p.snapshot(true).stage,"editing");
  p.item({...edit,status:"failed"},true);
  assert.doesNotMatch(p.snapshot(true).progress,/Edited/);
  assert.match(p.snapshot(true).progress,/Edit failed/);
  assert.equal(p.item({...edit,id:"ok",status:"completed"},true),true);
  assert.equal(p.item({...edit,id:"again",status:"completed"},true),false);
  assert.match(p.snapshot(true).progress,/Edited 1 file \(api.ts\)/);
  assert.doesNotMatch(JSON.stringify(p.snapshot(true)),/PRIVATE/);
  assert.equal(p.snapshot(true).stage,undefined);
});

test("only standalone check commands expose an exit status, without losing an earlier failure", () => {
  const p = new TurnProgress(cwd);
  for (const cmd of ["npm test || true","pytest | tee PRIVATE","printf 'npm test'","node --test && false"]) {
    assert.equal(p.item(command(cmd,cmd),true),false);
  }
  assert.doesNotMatch(p.snapshot(true).progress,/Test command|PRIVATE/);
  p.item(command("a","/tmp/env/bin/python -m pytest PRIVATE",{exitCode:2,status:"failed"}),true);
  p.item(command("b","npm run typecheck"),true);
  assert.match(p.snapshot(true).progress,/Test command exited with code 2.*Type check command exited with code 0/);
  p.item(command("c","pytest"),true);
  assert.match(p.snapshot(true).progress,/Test command exited with code 0/);
  assert.doesNotMatch(p.snapshot(true).progress,/PRIVATE|exited with code 2/);
});

test("long silent exploration offers a bounded progress update only on real work", t => {
  t.mock.timers.enable({apis:["Date"],now:1000});
  const p = new TurnProgress(cwd);
  assert.equal(p.item(command("1","git status"),true),false);
  t.mock.timers.tick(46000);
  assert.equal(p.item({type:"reasoning",id:"r"},true),undefined);
  assert.equal(p.snapshot(true).progressAt,1000);
  assert.equal(p.item(command("2","git status"),true),false);
  t.mock.timers.tick(134000);
  assert.equal(p.item(command("3","git status"),true),true);
  assert.equal(p.item(command("4","git status"),true),false);
  assert.equal(p.snapshot(true).progressAt,181000);
});
