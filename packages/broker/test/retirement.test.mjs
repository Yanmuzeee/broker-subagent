import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { AppServerRuntime, parseAgentId } from "../plugin/broker-subagent/dist/app-server.js";
import { RuntimeEvents } from "../plugin/broker-subagent/dist/runtime-events.js";

// Capture only retirement/backoff timers so App Server request timeouts keep
// using real timers and can complete normally.
function retirementTimers() {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (fn, ms = 0, ...args) => {
    if (Number(ms) < 20_000) return realSetTimeout(fn, ms, ...args);
    const timer = {
      delay: Number(ms),
      unrefd: false,
      cleared: false,
      fired: false,
      unref() {
        this.unrefd = true;
        return this;
      },
      fire() {
        if (this.cleared || this.fired) return false;
        this.fired = true;
        realSetTimeout(() => fn(...args), 0);
        return true;
      },
    };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer && typeof timer === "object" && "fired" in timer && "unrefd" in timer) {
      timer.cleared = true;
    } else {
      realClearTimeout(timer);
    }
  };
  return {
    active: () => timers.filter((timer) => !timer.cleared && !timer.fired),
    all: () => timers,
    restore() {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    },
  };
}

async function waitFor(check, message = "condition", timeout = 3_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(10);
  }
  throw new Error(`Timed out waiting for ${message}`);
}

function fixtureSource(statePath, logPath) {
  return `
import { appendFileSync, readFileSync } from "node:fs";
import readline from "node:readline";

const statePath = ${JSON.stringify(statePath)};
const logPath = ${JSON.stringify(logPath)};
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const state = () => {
  try { return JSON.parse(readFileSync(statePath, "utf8")); } catch { return {}; }
};
const record = (method, params) => appendFileSync(logPath, JSON.stringify({ method, params }) + "\\n");
const threads = new Map();
let nextId = 1;

function statusFor(threadId) {
  const s = state();
  if (s.threadStatus) return { type: s.threadStatus };
  const thread = threads.get(threadId);
  const turn = thread?.turns.at(-1);
  return { type: turn?.status === "inProgress" ? "active" : "idle" };
}

function threadView(thread, includeTurns = false) {
  return {
    id: thread.id,
    modelProvider: thread.modelProvider,
    model: thread.model,
    cwd: thread.cwd,
    status: statusFor(thread.id),
    turns: includeTurns ? thread.turns : [],
  };
}

function handle(message) {
  const { id, method, params = {} } = message;
  record(method, params);
  if (method === "initialize") {
    send({ id, result: { userAgent: "retirement-fixture" } });
    return;
  }
  if (method === "thread/start") {
    const thread = {
      id: "thread_" + (++nextId),
      modelProvider: params.modelProvider,
      model: params.model,
      cwd: params.cwd,
      turns: [],
    };
    threads.set(thread.id, thread);
    send({ id, result: {
      thread: threadView(thread, true),
      model: thread.model,
      modelProvider: thread.modelProvider,
      approvalPolicy: params.approvalPolicy,
      approvalsReviewer: params.approvalsReviewer,
      sandbox: { type: {
        "read-only": "readOnly",
        "workspace-write": "workspaceWrite",
        "danger-full-access": "dangerFullAccess",
      }[params.sandbox] },
    }});
    return;
  }
  if (method === "thread/resume") {
    const thread = threads.get(params.threadId);
    if (!thread) {
      send({ id, error: { code: -32602, message: "thread not found" } });
      return;
    }
    send({ id, result: {
      thread: threadView(thread, true),
      model: thread.model,
      modelProvider: thread.modelProvider,
    }});
    return;
  }
  if (method === "thread/read") {
    const thread = threads.get(params.threadId);
    if (!thread) {
      send({ id, error: { code: -32602, message: "thread not found" } });
      return;
    }
    const delayMs = state().delayReadMs ?? 0;
    setTimeout(() => send({ id, result: { thread: threadView(thread, false) } }), delayMs);
    return;
  }
  if (method === "turn/start") {
    const thread = threads.get(params.threadId);
    if (!thread) {
      send({ id, error: { code: -32602, message: "thread not found" } });
      return;
    }
    const s = state();
    const text = Array.isArray(params.input) ? params.input.map((item) => item?.text ?? "").join("\\n") : "";
    if (s.failTurnStart || text.includes("fail-start")) {
      if (s.ambiguous || text.includes("ambiguous")) {
        const turn = { id: "turn_" + (++nextId), status: "inProgress", items: [] };
        thread.turns.push(turn);
        send({ jsonrpc: "2.0", method: "turn/started", params: {
          threadId: thread.id,
          turn: { id: turn.id, status: "inProgress", items: [] },
        }});
      }
      send({ id, error: { code: -32000, message: "turn start failed" } });
      return;
    }
    const turn = { id: "turn_" + (++nextId), status: "inProgress", items: [] };
    thread.turns.push(turn);
    send({ id, result: { turn: { id: turn.id, status: "inProgress", items: [] } } });
    if (s.stayBusy || text.includes("stay-busy")) return;
    setTimeout(() => {
      send({ jsonrpc: "2.0", method: "turn/started", params: {
        threadId: thread.id,
        turn: { id: turn.id, status: "inProgress", items: [] },
      }});
      turn.status = "completed";
      send({ jsonrpc: "2.0", method: "turn/completed", params: {
        threadId: thread.id,
        turn: {
          id: turn.id,
          status: "completed",
          items: [{ type: "agentMessage", id: "message_" + turn.id, text: "done", phase: "final_answer" }],
        },
      }});
      if (s.lateNotificationMs) {
        setTimeout(() => send({ jsonrpc: "2.0", method: "thread/status/changed", params: {
          threadId: thread.id,
          status: { type: "idle" },
        }}), s.lateNotificationMs);
      }
    }, 5);
    return;
  }
  if (method === "thread/backgroundTerminals/list") {
    const s = state();
    if (s.terminalListError) {
      send({ id, error: { code: -32000, message: "terminal list failed" } });
      return;
    }
    if (s.terminalUncertain) {
      send({ id, result: { data: [], nextCursor: "next" } });
      return;
    }
    send({ id, result: { data: s.terminals ?? [], nextCursor: null } });
    return;
  }
  if (method === "thread/unsubscribe") {
    send({ id, result: { status: state().unsubscribeStatus ?? "unsubscribed" } });
    return;
  }
  send({ id, error: { code: -32601, message: "Method not found: " + method } });
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id !== undefined && message.method) handle(message);
});
process.on("SIGTERM", () => process.exit(0));
`;
}

async function harness(t) {
  const root = await mkdtemp(path.join(tmpdir(), "broker-retirement-"));
  const workspace = await mkdir(path.join(root, "workspace"), { recursive: true }).then(() =>
    realpath(path.join(root, "workspace")),
  );
  const statePath = path.join(root, "state.json");
  const logPath = path.join(root, "calls.jsonl");
  const fixturePath = path.join(root, "fixture.mjs");
  await writeFile(statePath, "{}", "utf8");
  await writeFile(logPath, "", "utf8");
  await writeFile(fixturePath, fixtureSource(statePath, logPath), "utf8");
  const route = {
    id: "fixture-route",
    description: "Retirement fixture",
    provider: "fake_provider",
    providerName: "Fake provider",
    model: "fake-model",
    baseUrl: "http://127.0.0.1:1",
    envHttpHeaders: {},
    tags: [],
    maxAccess: "read-only",
  };
  const runtime = new AppServerRuntime({
    checkCapacity: () => {},
    metadata: {
      version: 1,
      runtimeId: "fixture-runtime",
      access: "read-only",
      route,
      createdAt: new Date(0).toISOString(),
    },
    directory: path.join(root, "runtime"),
    process: { command: process.execPath, prefixArgs: [fixturePath] },
  }, process.env);
  t.after(async () => {
    await runtime.stop();
    await rm(root, { recursive: true, force: true });
  });
  return {
    runtime,
    workspace,
    setState: async (value) => writeFile(statePath, JSON.stringify(value), "utf8"),
    calls: async () => {
      const text = await readFile(logPath, "utf8");
      return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    },
  };
}

test("turn/start failure retires and failed unloads retry with bounded backoff", async (t) => {
  const timers = retirementTimers();
  t.after(() => timers.restore());
  const app = await harness(t);

  const started = await app.runtime.startAgent("fail-start", app.workspace);
  assert.equal(started.status, "failed");
  const { threadId } = parseAgentId(started.agentId);
  assert.equal(app.runtime.isAgentOwned(threadId), true);

  await waitFor(() => timers.active().length === 1, "initial retirement timer");
  const first = timers.active()[0];
  assert.equal(first.delay, 300_000);
  assert.equal(first.unrefd, true);

  // A live terminal blocks unloading, and a list error or an uncertain cursor
  // must never be treated as an empty terminal list.
  await app.setState({ terminals: [{ itemId: "item-1", processId: "1", command: "pytest", cwd: app.workspace }] });
  first.fire();
  await waitFor(() => timers.active().length === 1 && timers.active()[0].delay === 30_000, "first retry");
  assert.equal(timers.active()[0].unrefd, true);

  await app.setState({ terminalListError: true });
  timers.active()[0].fire();
  await waitFor(() => timers.active().length === 1 && timers.active()[0].delay === 60_000, "second retry");

  await app.setState({ terminalUncertain: true });
  timers.active()[0].fire();
  await waitFor(() => timers.active().length === 1 && timers.active()[0].delay === 120_000, "third retry");

  let calls = await app.calls();
  assert.equal(calls.some((call) => call.method === "thread/unsubscribe"), false);

  await app.setState({});
  timers.active()[0].fire();
  await waitFor(() => !app.runtime.isAgentOwned(threadId), "resident agent release");
  await waitFor(() => timers.active().length === 0, "no retirement timer left");
  calls = await app.calls();
  assert.equal(calls.filter((call) => call.method === "thread/unsubscribe").length, 1);
});

test("an ambiguous turn/start failure stays resident when the thread is still active", async (t) => {
  const timers = retirementTimers();
  t.after(() => timers.restore());
  const app = await harness(t);

  const started = await app.runtime.startAgent("fail-start ambiguous", app.workspace);
  assert.equal(started.status, "running");
  const { threadId } = parseAgentId(started.agentId);
  assert.equal(app.runtime.isAgentOwned(threadId), true);
  assert.equal(timers.active().length, 0);
});

test("active thread status blocks unload until the thread is quiet", async (t) => {
  const timers = retirementTimers();
  t.after(() => timers.restore());
  const app = await harness(t);

  const started = await app.runtime.startAgent("complete", app.workspace);
  const { threadId } = parseAgentId(started.agentId);
  await waitFor(async () => (await app.runtime.snapshotFor(threadId)).status === "completed", "completion");
  await waitFor(() => timers.active().length === 1 && timers.active()[0].delay === 300_000, "retirement timer");

  await app.setState({ threadStatus: "active" });
  timers.active()[0].fire();
  await waitFor(() => timers.active().length === 1 && timers.active()[0].delay === 30_000, "busy retry");
  let calls = await app.calls();
  assert.equal(calls.some((call) => call.method === "thread/unsubscribe"), false);

  await app.setState({});
  timers.active()[0].fire();
  await waitFor(() => !app.runtime.isAgentOwned(threadId), "release after quiet");
  calls = await app.calls();
  assert.equal(calls.filter((call) => call.method === "thread/unsubscribe").length, 1);
});

test("reuse during an in-flight unload waits and resumes the thread", async (t) => {
  const timers = retirementTimers();
  t.after(() => timers.restore());
  const app = await harness(t);

  await app.setState({ delayReadMs: 60 });
  const started = await app.runtime.startAgent("complete", app.workspace);
  const { threadId } = parseAgentId(started.agentId);
  await waitFor(async () => (await app.runtime.snapshotFor(threadId)).status === "completed", "completion");
  await waitFor(() => timers.active().length === 1, "retirement timer");
  timers.active()[0].fire();
  await waitFor(async () => (await app.calls()).some((call) => call.method === "thread/read"), "in-flight unload");
  await app.setState({ delayReadMs: 0 });

  const reused = await app.runtime.send(threadId, "stay-busy", undefined, app.runtime.route);
  assert.equal(reused.status, "running");
  assert.equal(app.runtime.isAgentOwned(threadId), true);
  const calls = await app.calls();
  assert.equal(calls.filter((call) => call.method === "thread/unsubscribe").length, 1);
  const methods = calls.map((call) => call.method);
  assert.ok(methods.lastIndexOf("thread/resume") > methods.indexOf("thread/unsubscribe"));
});

test("later activity, reuse and stop cancel or re-arm retirement safely", async (t) => {
  const timers = retirementTimers();
  t.after(() => timers.restore());
  const app = await harness(t);

  // Later thread activity restarts the full quiet period without unloading.
  await app.setState({ lateNotificationMs: 30 });
  const first = await app.runtime.startAgent("complete", app.workspace);
  const { threadId } = parseAgentId(first.agentId);
  await waitFor(async () => (await app.runtime.snapshotFor(threadId)).status === "completed", "completion");
  await waitFor(() => timers.active().length === 1, "retirement timer");
  await delay(100);
  const readsBefore = (await app.calls()).filter((call) => call.method === "thread/read").length;
  timers.active()[0].fire();
  await waitFor(() => timers.active().length === 1 && timers.active()[0].delay === 300_000, "re-armed quiet timer");
  const calls = await app.calls();
  assert.equal(calls.filter((call) => call.method === "thread/read").length, readsBefore);
  assert.equal(calls.some((call) => call.method === "thread/unsubscribe"), false);

  // Reuse cancels the pending timer; a stale timer cannot unload the new turn.
  await app.setState({});
  const stale = timers.active()[0];
  const reused = await app.runtime.send(threadId, "stay-busy", undefined, app.runtime.route);
  assert.equal(reused.status, "running");
  assert.equal(stale.cleared, true);
  assert.equal(timers.active().length, 0);
  stale.fire();
  await delay(50);
  assert.equal(app.runtime.isAgentOwned(threadId), true);

  // Stopping the runtime clears any pending retirement timer.
  const second = await app.runtime.startAgent("fail-start", app.workspace);
  await waitFor(() => timers.active().length === 1, "second retirement timer");
  await app.runtime.stop();
  const stopped = timers.active().length === 1 ? timers.active()[0] : timers.all().at(-1);
  assert.equal(stopped.cleared, true);
  assert.equal(second.status, "failed");
});

test("terminal cleanup is scoped to the current turn and unload verifies ownership", async () => {
  const events = new RuntimeEvents(600000, true);
  let list = [
    { itemId: "a", processId: "1", command: "pytest" },
    { itemId: "b", processId: "2", command: "sleep 5" },
    { itemId: "a2", processId: "3", command: "pytest" },
    { itemId: "train", processId: "4", command: "python train.py" },
    { itemId: "foreign", processId: "5", command: "pytest" },
  ];
  const terminated = [];
  const request = async (method, params) => {
    if (method === "thread/backgroundTerminals/list") return { data: list, nextCursor: null };
    if (method === "thread/backgroundTerminals/terminate") {
      terminated.push(params.processId);
      list = list.filter((item) => item.processId !== params.processId);
      return { terminated: true };
    }
    if (method === "thread/unsubscribe") return { status: "unsubscribed" };
    throw new Error(`Unexpected ${method}`);
  };
  events.observe("item/started", { turnId: "t1", item: { type: "commandExecution", id: "a", command: "pytest" } });
  events.observe("item/started", { turnId: "t1", item: { type: "commandExecution", id: "b", command: "sleep 5" } });
  events.observe("item/started", { turnId: "t2", item: { type: "commandExecution", id: "a2", command: "pytest" } });
  events.observe("item/started", { turnId: "t2", item: { type: "commandExecution", id: "train", command: "python train.py" } });

  assert.deepEqual(await events.cleanup("thread-1", request, false, () => true, "t1"), { stopped: 2, retained: 3 });
  assert.deepEqual(terminated, ["1", "2"]);
  assert.deepEqual(await events.cleanup("thread-1", request, false, () => true, "t2"), { stopped: 1, retained: 2 });
  assert.deepEqual(terminated, ["1", "2", "3"]);

  const nonEmpty = async (method) => {
    if (method === "thread/backgroundTerminals/list") {
      return { data: [{ itemId: "a", processId: "9", command: "pytest" }], nextCursor: null };
    }
    throw new Error(`Unexpected ${method}`);
  };
  assert.equal(await events.unload("thread-1", nonEmpty, () => true), false);

  let unsubscribed = 0;
  const uncertain = async (method) => {
    if (method === "thread/backgroundTerminals/list") return { data: [], nextCursor: "more" };
    unsubscribed++;
    return { status: "unsubscribed" };
  };
  await assert.rejects(events.unload("thread-1", uncertain, () => true));
  assert.equal(unsubscribed, 0);

  let valid = true;
  const reused = async (method) => {
    if (method === "thread/backgroundTerminals/list") return { data: [], nextCursor: null };
    valid = false;
    return { status: "unsubscribed" };
  };
  assert.equal(await events.unload("thread-1", reused, () => valid), false);

  assert.equal(
    await events.release("thread-1", async () => ({ status: "notLoaded" }), () => true),
    true,
  );
});
