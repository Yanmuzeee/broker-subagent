import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseWork, ROLES } from "#shared/coordination/handoff";
import { parseConfig, requireAccess, requireRoute } from "../plugin/broker-subagent/dist/config.js";
import { workerPermissions } from "../plugin/broker-subagent/dist/permissions.js";

const file = fileURLToPath(new URL("../examples/broker.subagent.json", import.meta.url));
const sample = JSON.parse(await readFile(file, "utf8"));
const cwd = path.resolve("workspace");
const full = { sandbox: "danger-full-access", reviewer: "user", cwd, rules: [] };
const managed = { sandbox: "workspace-write", reviewer: "auto_review", cwd, rules: [{ root: cwd, access: "write" }] };
const observer = ["explorer", "reviewer", "researcher"];
const writer = ["implementer", "tester", "debugger"];
const assignment = (role, overrides = {}) => ({ name: role, role, task: "Exercise role permissions", ...overrides });

function effective(route, work, host) {
  return workerPermissions(requireAccess(route, work.access), route, host, cwd).sandbox;
}

test("the shipped inheriting route follows live permissions only for writing roles", () => {
  const route = requireRoute(parseConfig(sample, file), sample.defaultRoute);
  assert.equal(route.maxAccess, "inherit");
  const roles = [...observer, ...writer];
  assert.deepEqual([...roles].sort(), Object.keys(ROLES).sort());
  for (const work of parseWork(roles.map(role => assignment(role)))) {
    assert.equal(effective(route, work, undefined), "read-only", work.role);
    for (const host of [managed, full]) {
      assert.equal(effective(route, work, host), observer.includes(work.role) ? "read-only" : host.sandbox, work.role);
    }
  }
  for (const role of writer) {
    for (const access of ["read-only", "workspace-write"]) {
      const [work] = parseWork([assignment(role, { access })]);
      assert.equal(effective(route, work, full), access, role);
    }
  }
});

test("observation roles reject file ownership and write requests", () => {
  for (const role of observer) {
    for (const override of [{ owns: ["file.js"] }, { access: "workspace-write" }]) {
      assert.throws(() => parseWork([assignment(role, override)]), { code: "invalid_input" });
    }
  }
});

test("omitted and read-only route limits stay read-only even under Full Access", () => {
  for (const limit of [undefined, "read-only"]) {
    const input = structuredClone(sample);
    const entry = input.routes[input.defaultRoute];
    if (limit === undefined) delete entry.maxAccess;
    else entry.maxAccess = limit;
    const route = requireRoute(parseConfig(input, file), input.defaultRoute);
    assert.equal(route.maxAccess, "read-only");
    const [work] = parseWork([assignment("implementer", { owns: ["file.js"] })]);
    assert.equal(effective(route, work, full), "read-only");
    assert.throws(() => requireAccess(route, "workspace-write"), { code: "access_denied" });
  }
});
