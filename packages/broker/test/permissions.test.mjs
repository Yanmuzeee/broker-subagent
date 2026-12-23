import assert from "node:assert/strict";
import test from "node:test";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { hostPermissions, workerPermissions } from "../plugin/broker-subagent/dist/permissions.js";
import { requireAccess } from "../plugin/broker-subagent/dist/config.js";

const cwd = path.resolve("workspace");
const route = { id: "test", maxAccess: "inherit" };
const turn = "x-codex-turn-metadata";
const state = "codex/sandbox-state";
const full = {
  threadId: "alpha",
  [turn]: { thread_id: "alpha", turn_id: "one", sandbox_mode: "danger-full-access",
    sandbox: "none", auto_review_enabled: false },
  [state]: { permissionProfile: { type: "disabled" }, sandboxCwd: pathToFileURL(cwd).href },
};
const managed = {
  ...full,
  [turn]: { ...full[turn], sandbox: "seccomp", sandbox_mode: "workspace-write", auto_review_enabled: true },
  [state]: { ...full[state], permissionProfile: {
    type: "managed", network: "restricted",
    file_system: { type: "restricted", entries: [{ path: { type: "path", path: cwd }, access: "write" }] },
  } },
};

function effective(meta, requested, root = cwd, r = route) {
  return workerPermissions(requireAccess(r, requested), r, hostPermissions(meta), root);
}

test("native approvals, read-only mode and explicit per-task ceilings", () => {
  assert.deepEqual(effective(managed), { approvalPolicy: "on-request", approvalsReviewer: "auto_review", sandbox: "workspace-write" });
  const ro = { ...managed, [turn]: { ...managed[turn], sandbox_mode: "read-only", auto_review_enabled: false } };
  assert.deepEqual(effective(ro, "workspace-write"), { approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: "read-only" });
  assert.deepEqual(effective(full), { approvalPolicy: "never", approvalsReviewer: "user", sandbox: "danger-full-access" });
  for (const limit of ["read-only", "workspace-write"]) assert.equal(effective(full, limit).sandbox, limit);
  assert.equal(effective(full, undefined, cwd + "-other").sandbox, "danger-full-access");
  assert.equal(effective(full, undefined, path.join(cwd, "nested")).sandbox, "danger-full-access");
  for (const access of ["inherit", "danger-full-access"]) assert.throws(() => requireAccess(route, access));
});

test("only applicable Codex temporary roots grant write access", () => {
  const profile = structuredClone(managed);
  const entries = profile[state].permissionProfile.file_system.entries;
  const temp = path.resolve("/tmp");
  entries.push({ path: {type:"special",value:{kind:"root"}}, access:"read" });
  entries.push({ path: {type:"special",value:{kind:"slash_tmp"}}, access:"write" });
  assert.equal(effective(profile, undefined, temp).sandbox, process.platform === "win32" ? "read-only" : "workspace-write");
  entries.pop();
  entries.push({ path:{type:"special",value:{kind:"tmpdir"}},access:"write" });
  const saved = process.env.TMPDIR;
  try {
    delete process.env.TMPDIR;
    assert.equal(effective(profile, undefined, temp).sandbox, "read-only");
    process.env.TMPDIR = temp;
    assert.equal(effective(profile, undefined, temp).sandbox, "workspace-write");
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
  }
});

test("no permission escalation from missing, mismatched or contradictory Codex envelopes", () => {
  for (const meta of [
    undefined, {}, full[turn], { ...full, threadId: "other" },
    { ...full, [turn]: { ...full[turn], auto_review_enabled: true } },
    { ...full, [state]: managed[state] }, { ...full, [state]: undefined },
    { ...full, [state]: { ...full[state], permissionProfile: { type: "external" } } },
    { ...full, [state]: { ...full[state], sandboxCwd: "https://example.invalid" } },
    { ...full, "codex/sandbox-state-meta": managed[state] },
  ]) {
    assert.equal(effective(meta).sandbox, "read-only");
    assert.equal(effective(meta, "workspace-write").sandbox, "read-only");
    assert.equal(effective(meta).approvalPolicy, "on-request");
  }
  assert.equal(effective(undefined).approvalsReviewer, "auto_review");
});

test("existing route caps and explicit write restrictions remain in force", () => {
  const writable = { ...route, maxAccess: "workspace-write" };
  for (const meta of [full, undefined]) {
    assert.equal(effective(meta, undefined, cwd, writable).sandbox, "read-only");
    assert.equal(effective(meta, "workspace-write", cwd, writable).sandbox, "workspace-write");
  }
  const readonly = { ...route, maxAccess: "read-only" };
  assert.throws(() => effective(full, "workspace-write", cwd, readonly));
  assert.equal(workerPermissions("inherit", readonly, hostPermissions(full), cwd).sandbox, "read-only");
});

test("cross-project host ACLs distinguish readable, writable and protected targets", () => {
  const other = cwd + "-other";
  const m = structuredClone(managed);
  const rules = m[state].permissionProfile.file_system.entries;
  const entry = (root, access) => ({ path: {type:"path", path:root}, access });
  rules.push({path:{type:"special",value:{kind:"root"}},access:"read"});
  assert.equal(effective(m,undefined,other).sandbox,"read-only");
  rules.push(entry(other,"write"), entry(path.join(other,".git"),"read"), entry(path.join(other,".codex"),"read"));
  assert.equal(effective(m,undefined,other).sandbox,"workspace-write");
  assert.equal(effective(m,undefined,path.join(other,"src")).sandbox,"workspace-write");
  assert.equal(effective(m,undefined,path.join(other,".git","hooks")).sandbox,"read-only");
  assert.equal(effective(m,"read-only",other).sandbox,"read-only");
  assert.equal(effective(m,undefined,other+"2").sandbox,"read-only");
  rules.push(entry(path.join(other,"private"),"read"));
  assert.equal(effective(m,undefined,other).sandbox,"read-only");
  assert.equal(effective(m,undefined,path.join(other,"private")).sandbox,"read-only");
  rules.push(entry(other,"deny"));
  assert.throws(()=>effective(m,undefined,other),{code:"workspace_denied"});
});

test("scoped or unsupported profiles cannot gain access by changing cwd", () => {
  assert.throws(()=>effective(managed,undefined,cwd+"-other"),{code:"workspace_denied"});
  const m=structuredClone(managed);
  m[state].permissionProfile.file_system.entries.push({access:"deny",path:{type:"glob_pattern",pattern:"**/.env"}});
  assert.throws(()=>effective(m),{code:"workspace_denied"});
});
