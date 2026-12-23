// Drives the packaged Broker STDIO server against the real `codex` binary.
// The provider is a local mock (./mock-responses.mjs); no provider account,
// key, or network access is used. Every Codex home, Broker data directory and
// workspace is temporary, so ~/.codex is never read or written.
//
// Run with `npm run test:codex`. Set MIXAGENTS_BROKER_CODEX_BIN to test a
// specific Codex build instead of the `codex` on PATH.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { submit, stop, envelope } from "../fixtures/switch.mjs";
import { execFile, spawn } from "node:child_process";
import { access, mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { after, before, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Resvg } from "@resvg/resvg-js";

import { startMockProvider } from "./mock-responses.mjs";
import { resolveCodexProcess } from "../../plugin/broker-subagent/dist/codex-process.js";

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const serverPath = path.join(packageRoot, "plugin", "broker-subagent", "dist", "server.js");
const WAIT_MS = 60_000;
const TEST_TIMEOUT_MS = 180_000;

const ROUTES = {
  alpha: { key: "ALPHA_ROUTE_KEY", secret: "alpha-route-secret-6f1c", model: "mock-alpha-model" },
  beta: { key: "BETA_ROUTE_KEY", secret: "beta-route-secret-93ad", model: "mock-beta-model" },
};

async function findCodex() {
  const configured = process.env.MIXAGENTS_BROKER_CODEX_BIN;
  if (configured) return path.resolve(configured);
  if (process.platform === "win32") return resolveCodexProcess("codex").command;
  const names = ["codex"];
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const name of names) {
      const candidate = path.join(directory, name);
      try {
        await access(candidate, constants.X_OK);
        return candidate;
      } catch {
        // Keep looking.
      }
    }
  }
  throw new Error(
    "No `codex` on PATH. Install it (npm install --global @openai/codex) or set MIXAGENTS_BROKER_CODEX_BIN.",
  );
}

const codexBin = await findCodex();
const codexVersion = (await promisify(execFile)(codexBin, ["--version"])).stdout.trim();
console.log(`Real Codex check against ${codexVersion} (${codexBin})`);

// Names the broken promise and the Codex build in every failure.
function promise(name, ...rest) {
  const body = rest.pop();
  const options = rest[0] ?? {};
  test(`[${codexVersion}] ${name}`, { timeout: TEST_TIMEOUT_MS, ...options }, async () => {
    try {
      await body();
    } catch (error) {
      const wrapped = new Error(
        `Broker promise broken on ${codexVersion}: ${name}\n${error?.message ?? error}`,
        { cause: error },
      );
      throw wrapped;
    }
  });
}

class McpClient {
  constructor(child) {
    this.child = child;
    this.elicitations = [];
    this.nextId = 1;
    this.pending = new Map();
    readline
      .createInterface({ input: child.stdout, crlfDelay: Infinity })
      .on("line", (line) => this.#accept(JSON.parse(line)));
  }

  #send(message) {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const result = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.#send({ jsonrpc: "2.0", id, method, params });
    return result;
  }

  notify(method, params = {}) {
    this.#send({ jsonrpc: "2.0", method, params });
  }

  #accept(message) {
    if (message.method === "elicitation/create") {
      // Stands in for the host approving a worker's approval request.
      this.elicitations.push(message.params);
      this.#send({
        jsonrpc: "2.0",
        id: message.id,
        result: { action: "accept", content: { decision: "approve" } },
      });
      return;
    }
    if (message.method && message.id !== undefined) {
      // The client advertises no roots; refuse anything else.
      this.#send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "Unsupported client method" },
      });
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (message.error) pending.reject(new Error(message.error.message));
    else pending.resolve(message.result);
  }
}

// Writes a two-route Broker configuration. Both routes point at the mock, on
// different base paths, so every request shows which route sent it.
async function prepareInstallation(mock) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "broker-subagent-codex-")));
  const installation = {
    root,
    home: path.join(root, "home"),
    codexHome: path.join(root, "codex-home"),
    dataDir: path.join(root, "state"),
    workspace: path.join(root, "workspace"),
    configPath: path.join(root, "broker.json"),
  };
  await Promise.all(
    [installation.home, installation.codexHome, installation.workspace].map((directory) =>
      mkdir(directory),
    ),
  );
  await submit(installation.home, "test-thread", "/broker/on");
  const routes = {};
  for (const [id, route] of Object.entries(ROUTES)) {
    routes[id] = {
      description: `Mock route ${id}`,
      provider: `mock_${id}`,
      providerName: `Mock ${id}`,
      model: route.model,
      baseUrl: `${mock.origin}/${id}/v1`,
      envKey: route.key,
      reasoningEffort: "max",
      contextWindow: 600_000,
      useWorkerCatalog: true,
      maxOutputTokens: 384_000,
      maxAccess: "read-only",
    };
  }
  await writeFile(
    installation.configPath,
    `${JSON.stringify(
      {
        workspaceRoots: [installation.workspace],
        defaultRoute: "alpha",
        maxConcurrentAgents: 12,
        dataDir: installation.dataDir,
        codexBin,
        routes,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(path.join(installation.codexHome, "config.toml"), 'service_tier = "fast"\n');
  return installation;
}

// Starts one Broker MCP server over an installation. Two servers over one
// installation share its data directory.
async function launchBroker(installation) {
  const environment = {
    PATH: process.env.PATH,
    TEST_MOCK_TENANT: "local-test-tenant",
    LANG: process.env.LANG ?? "C.UTF-8",
    TMPDIR: process.env.TMPDIR,
    SystemRoot: process.env.SystemRoot,
    HOME: installation.home,
    USERPROFILE: installation.home,
    CODEX_HOME: installation.codexHome,
    MIXAGENTS_BROKER_CONFIG: installation.configPath,
    MIXAGENTS_BROKER_CREDENTIALS_JSON: JSON.stringify(
      Object.fromEntries(Object.values(ROUTES).map((route) => [route.key, route.secret])),
    ),
    // Any request that is not for the local mock goes to a closed port, so
    // nothing leaves the machine even if Codex tries to reach a service.
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    http_proxy: "http://127.0.0.1:9",
    https_proxy: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };
  for (const name of Object.keys(environment)) {
    if (environment[name] === undefined) delete environment[name];
  }
  if (process.platform === "win32") {
    for (const key of ["SystemDrive","ComSpec","PATHEXT","TEMP","TMP","WINDIR","ProgramFiles","ProgramData","USERNAME","USERDOMAIN"]) {
      if (process.env[key]) environment[key] = process.env[key];
    }
    environment.APPDATA = path.join(installation.home,"AppData","Roaming");
    environment.LOCALAPPDATA = path.join(installation.home,"AppData","Local");
  }
  const child = spawn(process.execPath, [serverPath], {
    env: environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stderr = [];
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  const client = new McpClient(child);
  await client.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: { elicitation: {} },
    clientInfo: { name: "broker-codex-check", version: "1" },
  });
  client.notify("notifications/initialized");

  async function call(name, args = {}, _meta) {
    const result = await client.request("tools/call", { name, arguments: args, _meta: _meta ?? envelope("test-thread") });
    if (result.isError) {
      throw new Error(
        `${name} returned an error: ${JSON.stringify(result.structuredContent ?? result.content)}` +
          (stderr.length ? `\nBroker stderr:\n${stderr.join("")}` : ""),
      );
    }
    return result.structuredContent;
  }

  const handle = {
    pid: child.pid,
    call,
    // Returns the error a tool reports instead of throwing it.
    async refusal(name, args = {}) {
      const result = await client.request("tools/call", { name, arguments: args, _meta: envelope("test-thread") });
      assert.equal(result.isError, true, `${name} succeeded: ${JSON.stringify(result.structuredContent)}`);
      return result.structuredContent;
    },
    elicitations: client.elicitations,
    spawn(route, task) {
      return call("spawn_agent", { route, task, cwd: installation.workspace });
    },
    async wait(agentId) {
      const result = await call("wait_agent", { agentIds: [agentId], timeoutMs: WAIT_MS });
      return result.agents[0];
    },
    async close() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.stdin.end();
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill();
          resolve();
        }, 5_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
  openBrokers.add(handle);
  return handle;
}

// Every Broker started by this file, so `after` can stop them all.
const openBrokers = new Set();

// The processes below a Broker server: Codex App Server and any wrapper.
// Linux only, from /proc.
async function descendants(pid) {
  const parents = new Map();
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = await readFile(`/proc/${entry}/stat`, "utf8");
      const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      parents.set(Number(entry), parent);
    } catch {
      // The process exited while we looked.
    }
  }
  const found = [];
  const queue = [pid];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const [child, parent] of parents) {
      if (parent === current) {
        found.push(child);
        queue.push(child);
      }
    }
  }
  return found;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function describeRequests(requests) {
  return requests
    .map((record) => `${record.method} ${record.path} auth=${record.authorization ? "set" : "none"}`)
    .join("\n");
}

let mock;
let installation;
let broker;
const agents = {};

before(async () => {
  mock = await startMockProvider();
  installation = await prepareInstallation(mock);
  broker = await launchBroker(installation);
});

after(async () => {
  for (const open of openBrokers) await open.close();
  await mock?.close();
  if (installation) await rm(installation.root, { recursive: true, force: true });
});

describe("one Broker process", () => {
  promise("routes reports configured routes as available without calling the provider", async () => {
    const { routes } = await broker.call("routes");
    for (const id of Object.keys(ROUTES)) {
      const route = routes.find((candidate) => candidate.id === id);
      assert.ok(route, `route ${id} is missing from routes`);
      assert.equal(route.available, true, `route ${id} should be available`);
      assert.equal(route.model, ROUTES[id].model);
    }
    assert.equal(mock.requests.length, 0, "routes must not contact the provider");
  });

  promise("spawn_agent and wait_agent return the worker's final text", async () => {
    const spawned = await broker.spawn("alpha", "First task. [[reply:alpha-first]]");
    assert.ok(["starting", "running"].includes(spawned.status), `spawn status ${spawned.status}`);
    assert.equal(spawned.model, ROUTES.alpha.model);
    agents.followUp = spawned.agentId;

    const waited = await broker.wait(spawned.agentId);
    assert.equal(waited.status, "completed", JSON.stringify(waited));
    assert.equal(waited.output, "mock final: alpha-first");
  });

  promise("only the selected route's endpoint, model and credential are used", async () => {
    const requests = mock.responseRequests();
    assert.ok(requests.length > 0, "the provider saw no request");
    for (const record of requests) {
      assert.ok(record.path.startsWith("/alpha/"), `request went to ${record.path}`);
      assert.equal(record.authorization, `Bearer ${ROUTES.alpha.secret}`);
      assert.equal(record.body?.model, ROUTES.alpha.model);
    }
    for (const record of mock.requests) {
      assert.ok(!record.path.startsWith("/beta/"), `unused route beta was contacted: ${record.path}`);
      const seen = `${record.authorization ?? ""}\n${record.rawBody}`;
      assert.ok(!seen.includes(ROUTES.beta.secret), "route beta's credential reached the provider");
    }
  });

  promise("workers are offered no Broker or multi-agent delegation tools", async () => {
    const first = mock.responseRequests()[0];
    assert.ok(first, "the provider saw no request");
    const delegation = first.tools.filter((name) => /agent|broker/i.test(name));
    assert.deepEqual(delegation, [], `worker tools: ${first.tools.join(", ")}`);
  });

  promise("twelve simultaneous assignments use route effort and ignore controller Fast", async () => {
    const tasks = Array.from({ length: 12 }, (_, index) => ({ task: `batch [[mock:thinking]] [[reply:job-${index}]]` }));
    tasks[1].reasoningEffort = "low";
    const result = await broker.call("spawn_agent", { cwd: installation.workspace, tasks });
    const agentIds = result.agents.map((agent) => agent.agentId);
    assert.equal(new Set(agentIds).size, 12, JSON.stringify(result));
    const live = await Promise.all(tasks.map(t=>mock.waitFor(r=>r.userText.includes(t.task),WAIT_MS,"parallel stream")));
    assert.equal(new Set(live).size,12);
    assert.ok(live.every(r=>!r.closed && r.finish));
    for (const reply of live) reply.finish();
    const waited = await broker.call("wait_agent", { agentIds, waitForAll: true, timeoutMs: WAIT_MS });
    for (const [i, agent] of waited.agents.entries()) {
      assert.equal(agent.output, "original handoff", JSON.stringify(agent));
      assert.equal(agent.agentId,agentIds[i]);
      const request = mock.responseRequests().find((record) => record.userText.includes(tasks[i].task));
      assert.equal(request.body.reasoning?.effort, i === 1 ? "low" : "max");
      assert.equal(request.body.service_tier, undefined);
    }
  });

  promise("send to a completed agent starts a follow-up turn on the same thread", async () => {
    const before = mock.responseRequests().length;
    const sent = await broker.call("send", {
      agentId: agents.followUp,
      message: "Second task. [[reply:alpha-second]]",
    });
    assert.equal(sent.agentId, agents.followUp);
    const waited = await broker.wait(agents.followUp);
    assert.equal(waited.status, "completed", JSON.stringify(waited));
    assert.equal(waited.output, "mock final: alpha-second");

    const followUp = mock.responseRequests().slice(before).at(0);
    assert.ok(followUp, "the follow-up turn made no provider request");
    assert.match(
      followUp.rawBody,
      /\[\[reply:alpha-first\]\]/,
      "the follow-up request does not carry the first turn, so it is not the same thread",
    );
  });

  promise("600k workers compact at 540k, above the fallback model ceiling", async () => {
    for (const total of [539999, 540000]) {
      const initial = await broker.spawn("alpha", `[[usage:${total}]]`);
      assert.equal((await broker.wait(initial.agentId)).status, "completed");
      const before = mock.responseRequests().length;
      await broker.call("send", { agentId: initial.agentId, message: "[[reply:after-budget]]" });
      const final = await broker.wait(initial.agentId);
      assert.equal(final.output, "mock final: after-budget");
      const requests = mock.responseRequests().slice(before);
      assert.equal(requests.length, total === 540000 ? 2 : 1, `at ${total} tokens`);
    }
  });

  promise("a provider failure surfaces as failed with an error", async () => {
    const spawned = await broker.spawn("alpha", "This one fails. [[mock:fail]]");
    agents.failed = spawned.agentId;
    const waited = await broker.wait(spawned.agentId);
    assert.equal(waited.status, "failed", JSON.stringify(waited));
    assert.equal(typeof waited.error, "string");
    assert.notEqual(waited.error.trim(), "", "a failed turn must carry an error");
  });

  promise("interrupt_agent stops an open turn and the thread accepts a later send", async () => {
    const task = "Hold this one open. [[mock:hold]] [[reply:held]]";
    const spawned = await broker.spawn("alpha", task);
    agents.interrupted = spawned.agentId;
    await mock.waitFor((record) => record.userText.includes("[[mock:hold]]"), WAIT_MS, "the held turn");

    const interrupted = await broker.call("interrupt_agent", { agentId: spawned.agentId });
    assert.equal(interrupted.previousStatus, "running");
    assert.equal(interrupted.agent.status, "interrupted");
    const waited = await broker.wait(spawned.agentId);
    assert.equal(waited.status, "interrupted", JSON.stringify(waited));

    await broker.call("send", {
      agentId: spawned.agentId,
      message: "Continue normally. [[reply:after-interrupt]]",
    });
    const resumed = await broker.wait(spawned.agentId);
    assert.equal(resumed.status, "completed", JSON.stringify(resumed));
    assert.equal(resumed.output, "mock final: after-interrupt");

    // Leave one agent interrupted for the restart check.
    const left = await broker.spawn("alpha", "Hold this one too. [[mock:hold]] [[reply:left]]");
    agents.leftInterrupted = left.agentId;
    await mock.waitFor((record) => record.userText.includes("[[reply:left]]"), WAIT_MS, "the second held turn");
    const stopped = await broker.call("interrupt_agent", { agentId: left.agentId });
    assert.equal(stopped.agent.status, "interrupted");
  });

  promise("the route credential is not visible to a worker shell command", async () => {
    const spawned = await broker.spawn("alpha", "Print the environment. [[mock:env]]");
    agents.environment = spawned.agentId;
    const first = await mock.waitFor(
      (record) => record.userText.includes("[[mock:env]]"),
      WAIT_MS,
      "the environment turn",
    );
    const waited = await broker.wait(spawned.agentId);
    assert.equal(waited.status, "completed", JSON.stringify(waited));
    assert.notEqual(
      waited.output,
      "mock: no shell tool",
      `no known shell tool in this build; tools offered: ${first.tools.join(", ")}`,
    );
    assert.ok(
      broker.elicitations.some((request) => /run a command outside its sandbox/.test(request.message)),
      "the escalated command's approval request did not reach the host",
    );

    const outputs = mock
      .responseRequests()
      .flatMap((record) => record.functionOutputs)
      .filter((item) => /^call_env_/.test(item.call_id));
    assert.equal(outputs.length, 1, "Codex did not return the shell command's output");
    const text = typeof outputs[0].output === "string"
      ? outputs[0].output
      : JSON.stringify(outputs[0].output);
    // The command must actually have run, or the absence below proves nothing.
    assert.match(text, /\bPATH=/, `the shell command did not run:\n${text.slice(0, 800)}`);
    assert.doesNotMatch(text, /BROKER_IMAGE_RELAY_TOKEN=/);
    for (const route of Object.values(ROUTES)) {
      assert.ok(!text.includes(route.secret), `${route.key}'s value is visible to worker commands`);
      assert.ok(!text.includes(`${route.key}=`), `${route.key} is set in worker commands`);
    }
  });
});

describe("Broker restart on the same data directory", () => {
  promise("a fresh Broker process recovers agents from App Server history", async () => {
    await broker.close();
    const providerRequests = mock.requests.length;
    broker = await launchBroker(installation);

    const { agents: listed } = await broker.call("list_agents",{history:true});
    const expected = [
      ["follow-up agent", agents.followUp, "completed"],
      ["failed agent", agents.failed, "failed"],
      ["interrupted then resumed agent", agents.interrupted, "completed"],
      ["interrupted agent", agents.leftInterrupted, "interrupted"],
      ["shell agent", agents.environment, "completed"],
    ];
    assert.ok(agents.followUp, "no agent was created earlier in this run");
    for (const [label, agentId, status] of expected) {
      if (!agentId) continue; // Its own check already failed.
      const found = listed.find((agent) => agent.agentId === agentId);
      assert.ok(found, `list_agents does not include the ${label}`);
      assert.equal(found.status, status, `list_agents status of the ${label}`);
    }

    const recovered = await broker.wait(agents.followUp);
    assert.equal(recovered.status, "completed");
    assert.equal(recovered.output, "mock final: alpha-second");
    assert.equal(
      mock.requests.length,
      providerRequests,
      `recovery must not call the provider:\n${describeRequests(mock.requests.slice(providerRequests))}`,
    );
  });
});

// Two Broker connections for the same controller share a data directory. The
// Broker that started a worker owns it through its App Server's writer lock;
// the other reads the thread and must not take it over while that lock is
// held. This depends on how real Codex reports a thread loaded in another
// process and on the wording of its writer-lock refusal.
describe("two Broker processes on one data directory", () => {
  let shared;
  let owner;
  let observer;
  let held;

  before(async () => {
    shared = await prepareInstallation(mock);
    owner = await launchBroker(shared);
    observer = await launchBroker(shared);
  });

  after(async () => {
    await owner?.close();
    await observer?.close();
    if (shared) await rm(shared.root, { recursive: true, force: true });
  });

  async function spawnHeld(by, label) {
    const spawned = await by.call("spawn_agent", {
      route: "alpha",
      task: `Hold this open. [[mock:hold]] [[reply:${label}]]`,
      cwd: shared.workspace,
    });
    await mock.waitFor(
      (record) => record.userText.includes(`[[reply:${label}]]`),
      WAIT_MS,
      `the held turn ${label}`,
    );
    return spawned.agentId;
  }

  promise("another connection lists and waits on a running worker without an error", async () => {
    held = await spawnHeld(owner, "shared-held");
    const { agents: listed } = await observer.call("list_agents");
    assert.equal(listed.find((agent) => agent.agentId === held)?.status, "running");
    const waited = await observer.call("wait_agent", { agentIds: [held], timeoutMs: 1_500 });
    assert.equal(waited.timedOut, true);
    assert.equal(waited.effectiveTimeoutMs, 10000);
    assert.equal(waited.agents[0].status, "running");
  });

  promise("another connection's send and interrupt_agent are refused as agent_owned_elsewhere", async () => {
    assert.ok(held, "no running worker from the previous check");
    const sent = await observer.refusal("send", { agentId: held, message: "take it" });
    assert.equal(sent.code, "agent_owned_elsewhere", JSON.stringify(sent));
    const interrupted = await observer.refusal("interrupt_agent", { agentId: held });
    assert.equal(interrupted.code, "agent_owned_elsewhere", JSON.stringify(interrupted));
  });

  promise("another connection sees the owner's interrupt", async () => {
    assert.ok(held, "no running worker from the previous check");
    const stopped = await owner.call("interrupt_agent", { agentId: held });
    assert.equal(stopped.agent.status, "interrupted");
    const waited = await observer.call("wait_agent", { agentIds: [held], timeoutMs: 10_000 });
    assert.equal(waited.timedOut, false, JSON.stringify(waited));
    assert.equal(waited.agents[0].status, "interrupted");
  });

  promise("after the owner's Broker exits, another connection continues the thread", async () => {
    assert.ok(held, "no worker from the previous checks");
    await owner.close();
    const before = mock.responseRequests().length;
    await observer.call("send", { agentId: held, message: "Carry on. [[reply:taken-over]]" });
    const waited = await observer.wait(held);
    assert.equal(waited.status, "completed", JSON.stringify(waited));
    assert.equal(waited.output, "mock final: taken-over");
    const continued = mock.responseRequests().slice(before).at(0);
    assert.match(continued.rawBody, /unresolved decisions/i);
    assert.match(continued.rawBody, /acceptance criteria/i);
    assert.match(
      continued?.rawBody ?? "",
      /\[\[reply:shared-held\]\]/,
      "the continued turn does not carry the owner's history",
    );
  });

  promise(
    "after the owner's App Server is killed, another connection sees interrupted and continues",
    { skip: process.platform !== "linux" && "finds App Server processes through /proc" },
    async () => {
      owner = await launchBroker(shared);
      const crashed = await spawnHeld(owner, "crashed-held");
      const victims = await descendants(owner.pid);
      assert.ok(victims.length > 0, "found no App Server process under the owner's Broker");
      for (const pid of victims) process.kill(pid, "SIGKILL");
      const deadline = Date.now() + 10_000;
      while (victims.some(isAlive)) {
        assert.ok(Date.now() < deadline, "the owner's App Server did not exit");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      const waited = await observer.call("wait_agent", { agentIds: [crashed], timeoutMs: 10_000 });
      assert.equal(waited.timedOut, false, JSON.stringify(waited));
      assert.equal(waited.agents[0].status, "interrupted");
      await observer.call("send", { agentId: crashed, message: "Carry on. [[reply:after-crash]]" });
      const continued = await observer.wait(crashed);
      assert.equal(continued.status, "completed", JSON.stringify(continued));
      assert.equal(continued.output, "mock final: after-crash");
    },
  );
});

function hostMeta(cwd, mode) {
  const full = mode === "full";
  return {
    threadId: "test-thread",
    "x-codex-turn-metadata": {
      thread_id: "test-thread", turn_id: "test-turn", reasoning_effort: "max",
      auto_review_enabled: mode === "auto",
      sandbox_mode: full ? "danger-full-access" : "workspace-write",
      sandbox: full ? "none" : "seccomp",
    },
    "codex/sandbox-state": {
      sandboxCwd: pathToFileURL(cwd).href,
      permissionProfile: full ? { type: "disabled" } : {
        type: "managed", network: "restricted",
        file_system: { type: "restricted", entries: [
          { path: { type: "path", path: cwd }, access: "write" },
        ] },
      },
    },
  };
}

async function inheritanceFixture() {
  const fixture = await prepareInstallation(mock);
  const cfg = JSON.parse(await readFile(fixture.configPath, "utf8"));
  cfg.routes.alpha.maxAccess = "inherit";
  await writeFile(fixture.configPath, JSON.stringify(cfg));
  return fixture;
}

promise("host approvals use native Guardian on the worker route", async () => {
  const fixture = await inheritanceFixture();
  const client = await launchBroker(fixture);
  const cwd = fixture.workspace;
  try {
    if (process.platform === "win32") {
      await writeFile(path.join(cwd,"broker-probe.txt"),"probe-confirmed");
      const read = await client.call("spawn_agent", { cwd, access:"read-only", task:"[[mock:workspace-read]]" }, hostMeta(cwd,"ask"));
      const done = await client.wait(read.agentId);
      assert.equal(done.sandbox, "read-only");
      assert.equal(done.output, "read", JSON.stringify(mock.responseRequests().at(-1)?.functionOutputs));
      const backend = mock.responseRequests().at(-1).turn.sandbox;
      // A hosted runner without a usable native sandbox can require consent
      // even for Get-Content. It must never execute unsandboxed by default.
      if (backend === "windows_mxc") assert.equal(client.elicitations.length, 0);
      if (backend === "none") assert.equal(client.elicitations.length, 1);
      if (client.elicitations.length) {
        assert.equal(client.elicitations.length, 1);
        assert.match(client.elicitations[0].message, /outside its sandbox[\s\S]*broker-probe\.txt/);
      }
      console.log("Windows read guard:",backend,"approval requests:",client.elicitations.length);
      // Windows hosts with no available backend project legacy workspace-write
      // to readOnly. Verify the broker refuses that mismatch before inference.
      const before = mock.responseRequests().length;
      const probe = await client.call("spawn_agent", { cwd, task:"[[reply:write-profile]]" }, hostMeta(cwd,"auto"));
      const result = await client.wait(probe.agentId);
      if (result.status === "failed") {
        assert.match(result.error, /Codex limited this Windows worker to read-only/);
        assert.equal(mock.responseRequests().length, before);
      } else {
        assert.equal(result.sandbox, "workspace-write");
        assert.equal(result.output, "mock final: write-profile");
        assert.equal(mock.responseRequests().at(-1).turn.sandbox_mode,"workspace-write");
      }
    }
    for (const [mode, marker, expected] of [
      ["auto", "review", "ran"], ["auto", "review-deny", "blocked"], ["ask", "review", "ran"],
    ]) {
      const offset = mock.requests.length;
      const prompts = client.elicitations.length;
      const job = await client.call("spawn_agent", { cwd, ...(process.platform === "win32" && { access:"read-only" }),
        task: `Print the test marker. [[mock:${marker}]]` }, hostMeta(cwd, mode));
      const done = await client.wait(job.agentId);
      const calls = mock.requests.slice(offset);
      const reviewers = calls.filter(c => c.subagent === "guardian");
      const diagnostic = JSON.stringify({
        mode, marker, status:done.status, error:done.error, result:done.output, sandbox:done.sandbox,
        requests:calls.map(r=>[r.subagent,r.turn.sandbox,r.turn.auto_review_enabled,r.functionOutputs]),
        prompts:client.elicitations.slice(prompts).map(e=>e.message),
      });
      assert.equal(client.elicitations.length - prompts, mode === "auto" ? 0 : 1, diagnostic);
      assert.equal(reviewers.length > 0, mode === "auto", diagnostic);
      for (const call of reviewers) {
        assert.equal(call.path, "/alpha/v1/responses");
        assert.equal(call.authorization, `Bearer ${ROUTES.alpha.secret}`);
        assert.equal(call.body.model, ROUTES.alpha.model);
      }
      assert.equal(done.output, expected, diagnostic);
    }
  } finally {
    await client.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

promise("host permissions change on follow-ups, after restart and across a batch", async () => {
  const fixture = await inheritanceFixture();
  let client = await launchBroker(fixture);
  const cwd = fixture.workspace;
  const full = hostMeta(cwd, "full");
  async function run(method, args, meta, expected) {
    const offset = mock.requests.length;
    const workers = await client.call(method, args, meta);
    for (const agent of workers.agents ?? [workers]) {
      assert.equal((await client.wait(agent.agentId)).status, "completed");
    }
    const requests = mock.requests.slice(offset).filter(c => c.body?.model);
    const modes = requests.map(c => [c.turn?.sandbox_mode, c.turn?.auto_review_enabled]);
    assert.deepEqual(modes.sort(), expected.sort());
    return workers;
  }
  try {
    const { agents: batch } = await run("spawn_agent", {
      cwd, tasks: [{ task: "full" }, { task: "limit", access: "read-only" },
        { task: "limit", access: "workspace-write" }],
    }, full, [["danger-full-access", false], ["read-only", false], ["workspace-write", false]]);
    const args = { agentId: batch[0].agentId, message: "Follow up." };
    await run("send", args, hostMeta(cwd, "auto"), [["workspace-write", true]]);
    await run("send", args, hostMeta(cwd, "ask"), [["workspace-write", false]]);
    await run("send", args, full, [["danger-full-access", false]]);
    await client.close();
    client = await launchBroker(fixture);
    await run("send", args, undefined, [["read-only", true]]);
    await run("send", args, full, [["danger-full-access", false]]);
    // Tool arguments cannot substitute for host metadata.
    await run("spawn_agent", { cwd, task: "untrusted", _meta: full, host: full }, undefined,
      [["read-only", true]]);
    const held = await client.call("spawn_agent", { cwd, task: "[[mock:hold]] permission change" }, full);
    await mock.waitFor(record => record.userText.includes("[[mock:hold]] permission change"), WAIT_MS, "running full-access turn");
    try {
      const refused = await client.refusal("send", { agentId: held.agentId, message: "steer" });
      assert.equal(refused.code, "permission_changed");
    } finally {
      await client.call("interrupt_agent", { agentId: held.agentId });
    }
    assert.equal(client.elicitations.length, 0);
  } finally {
    await client.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

promise("workers invoke the dynamic reporting tool and pass redacted context to dependencies", async () => {
  const fixture = await inheritanceFixture();
  const cfg = JSON.parse(await readFile(fixture.configPath, "utf8"));
  cfg.workspaceRoots = [];
  await writeFile(fixture.configPath, JSON.stringify(cfg));
  const client = await launchBroker(fixture);
  const cwd = fixture.workspace;
  const meta = hostMeta(cwd, "ask");
  const call = (name, args) => client.call(name, args, meta);
  try {
    const start = mock.requests.length;
    const jobs = await call("spawn_agent", {
      cwd, context: "Plan: keep compatibility. password=DO_NOT_SEND_HERE",
      tasks: [{name:"api",task:"[[mock:team]]"}, {name:"tests",task:"test handler",dependsOn:["api"]}],
    });
    const result = await call("wait_agent", { agentIds: jobs.agents.map(a => a.agentId), waitForAll: true, timeoutMs: 10000 });
    assert.equal(result.timedOut,false);
    assert.equal(result.agents[0].output,"sent",JSON.stringify(result));
    assert.equal(result.agents[1].status,"completed");
    assert.ok([...(jobs.updates??[]),...(result.updates??[])].some(u=>u.kind==="finding" && u.message==="interface v2"));
    const traffic = mock.requests.slice(start).filter(r=>r.body?.model);
    assert.ok(traffic[0].tools.includes("team_message"));
    for (const request of traffic) {
      const developer = request.body.input.filter(item => item.role === "developer");
      assert.match(JSON.stringify(developer), /actual APIs and callers/i);
      assert.match(JSON.stringify(developer), /team_message.*blocker.*parent/i);
      assert.match(JSON.stringify(developer), /acceptance criteria/i);
    }
    assert.equal(traffic.length,3);
    assert.ok(traffic.every(r=>r.rawBody.includes("keep compatibility") && !r.rawBody.includes("DO_NOT_SEND_HERE")));
    assert.match(traffic.at(-1).userText,/sent/);
    const repeat = await call("spawn_agent",{cwd, name:"tests",task:"Verify once more."});
    assert.equal(repeat.agentId,result.agents[1].agentId);
    assert.equal(repeat.reused,true);
    assert.equal((await call("wait_agent",{agentIds:[repeat.agentId]})).agents[0].status,"completed");
    assert.match(mock.responseRequests().at(-1).rawBody, /acceptance criteria/i);
    assert.equal(client.elicitations.length, 0);
  } finally {
    await client.close();
    await rm(fixture.root, { recursive:true, force:true });
  }
});

promise("real command actions, check exits and milestones reach the controller while a turn is still active", async () => {
  const fixture = await inheritanceFixture();
  const client = await launchBroker(fixture);
  const cwd = fixture.workspace;
  const meta = hostMeta(cwd, "full");
  const call = (name, args = {}) => client.call(name, args, meta);
  try {
    await writeFile(path.join(cwd, "sample.txt"), "DO_NOT_RELAY_CONTENT");
    await writeFile(path.join(cwd, "check.test.mjs"), "console.log('DO_NOT_RELAY_LOG')");
    const start = mock.requests.length;
    const job = await call("spawn_agent", {cwd, name:"probe", task:"[[mock:activity]]"});
    const early = await call("wait_agent", {timeoutMs:1000});
    assert.equal(early.reason,"message");
    assert.equal(early.effectiveTimeoutMs,10000);
    assert.equal(early.agents[0].status,"running");
    await mock.waitFor(r => r.userText.includes("[[mock:activity]]") && r.functionOutputs.length === 3,
      10000, "milestone acknowledged");
    const snapshot = await call("list_agents");
    const live = snapshot.agents[0];
    assert.match(live.progress, /Read sample.txt/);
    assert.match(live.progress, /Test command exited with code 0/);
    assert.equal(live.lastReport.kind, "milestone");
    assert.match(live.lastReport.message, /验证已完成/);
    assert.doesNotMatch(JSON.stringify([early,snapshot]), /DO_NOT_RELAY|node --test/);
    assert.equal(mock.requests.slice(start).filter(r=>r.body?.model).length, 4);
    await call("interrupt_agent", {agentId:job.agentId});
    const resumed = await call("send", {agentId:job.agentId, message:"new turn [[reply:clean]]"});
    const done = await call("wait_agent", {agentIds:[resumed.agentId],waitForAll:true});
    assert.equal(done.agents[0].output, "mock final: clean");
    assert.doesNotMatch(JSON.stringify(done), /sample.txt|验证已完成/);
  } finally {
    await client.close();
    await rm(fixture.root,{recursive:true,force:true});
  }
});

promise("live reasoning stays private and uninterrupted unless explicitly urgent", async () => {
  const fixture = await prepareInstallation(mock);
  const client = await launchBroker(fixture);
  try {
    for (const urgent of [false, true]) {
      const tag = "[[mock:thinking]] " + (urgent ? "urgent" : "normal");
      const job = await client.call("spawn_agent", {cwd:fixture.workspace,task:tag});
      const held = await mock.waitFor(r=>r.userText.includes(tag), WAIT_MS, "streaming reasoning");
      const agentId=job.agentId;
      const deadline=Date.now()+5000;
      let live;
      do {
        await new Promise(r=>setTimeout(r,60));
        live=(await client.call("list_agents",{},envelope("test-thread"))).agents.find(x=>x.agentId===agentId);
      } while (Date.now()<deadline && !(live.streamEvents>=2));
      assert.equal(live.activity,"reasoning");
      assert.ok(live.streamEvents>=2);
      const earlier=live.streamEvents;
      await new Promise(r=>setTimeout(r,200));
      const snapshot=await client.call("list_agents",{},envelope("test-thread"));
      const current=snapshot.agents.find(a=>a.agentId===agentId);
      assert.ok(current.streamEvents>earlier);
      assert.ok(current.idleMs<180);
      assert.equal(current.stage,"reasoning");
      assert.doesNotMatch(JSON.stringify(snapshot),/PRIVATE_DELTA/);
      const offset=mock.requests.length;
      const ack=await client.call("send",{agentId,message:"[[reply:follow-up]]",...(urgent?{urgent:true}:{})});
      if (!urgent) {
        assert.equal(ack.pendingMessages,1);
        await new Promise(r=>setTimeout(r,160));
        assert.ok(!held.closed);
        assert.equal(mock.requests.length,offset);
        held.finish();
      }
      const final=(await client.call("wait_agent",{agentIds:[agentId],timeoutMs:5000,waitForAll:true},envelope("test-thread"))).agents[0];
      assert.equal(final.status,"completed");
      assert.match(final.output,/follow-up/);
      const next=mock.requests[offset];
      assert.equal(next.rawBody.includes("original handoff"),!urgent);
      if (!urgent) {
        assert.match(next.rawBody,/Broker mailbox notice. Read team_message once/);
        assert.doesNotMatch(next.rawBody,/\[\[reply:follow-up\]\]/);
        assert.equal(final.output,"follow-up via inbox");
        assert.equal(final.previousOutput,undefined);
      }
      assert.equal(next.body.reasoning.effort,"max");
      assert.ok(held.closed);
    }
  } finally {
    await client.close();
    await rm(fixture.root,{recursive:true,force:true});
  }
});

promise("stream retries and usage are visible without raw errors or reasoning",async()=>{
  const fixture=await prepareInstallation(mock);
  const client=await launchBroker(fixture);
  try {
    const job=await client.spawn("alpha","[[mock:retry]]");
    const result=await client.wait(job.agentId);
    assert.equal(result.health.retries,2);
    assert.equal(result.health.retrying,false);
    assert.equal(result.health.lastError,"responseStreamDisconnected");
    assert.equal(result.health.lastInputTokens,1);
    assert.equal(result.health.compactAt,540000);
  } finally {await client.close();await rm(fixture.root,{recursive:true,force:true});}
});

promise("interrupt stops only a verified transient terminal and respects keepBackground",async()=>{
  const fixture=await inheritanceFixture();
  const client=await launchBroker(fixture);
  const cwd=fixture.workspace;
  const meta=hostMeta(cwd,"full");
  try {
    for (const keepBackground of [true,false]) {
      const task="[[mock:term]] "+keepBackground;
      const job=await client.call("spawn_agent",{cwd,task,keepBackground},meta);
      await mock.waitFor(r=>r.userText.includes(task)&&r.functionOutputs.length>0,8000,"background sleep");
      const result=await client.call("interrupt_agent",{agentId:job.agentId},meta);
      assert.equal(result.agent.status,"interrupted");
      assert.deepEqual(result.agent.terminals,keepBackground?{stopped:0,retained:1}:{stopped:1,retained:0});
    }
  } finally {await client.close();await rm(fixture.root,{recursive:true,force:true});}
});

promise("sibling workspaces follow the effective host ACL on start and follow-up without directory approval", async () => {
  const fixture=await inheritanceFixture();
  const client=await launchBroker(fixture);
  try {
    const cwd=path.join(fixture.root,"api-gateway");
    await mkdir(cwd);
    const meta=hostMeta(fixture.workspace,"auto");
    const rules=meta["codex/sandbox-state"].permissionProfile.file_system.entries;
    rules.push({access:"read",path:{type:"special",value:{kind:"root"}}});
    const execute=async(name,args,host,sandbox,review)=>{
      const start=mock.requests.length;
      const job=await client.call(name,args,host);
      const done=await client.wait(job.agentId);
      assert.equal(done.status,"completed",JSON.stringify(done));
      const call=mock.requests.slice(start).find(r=>r.body?.model);
      assert.equal(call.turn.sandbox_mode,sandbox);
      assert.equal(call.turn.auto_review_enabled,review);
      assert.equal(job.sandbox,sandbox);
      return job.agentId;
    };
    const id=await execute("spawn_agent",{cwd,task:"check sibling"},meta,"read-only",true);
    const follow={agentId:id,message:"follow up"};
    rules.push({access:"write",path:{type:"path",path:cwd}});
    await execute("send",follow,meta,"workspace-write",true);
    rules.pop();
    await execute("send",follow,meta,"read-only",true);
    const full=hostMeta(fixture.workspace,"full");
    await execute("spawn_agent",{cwd,task:"full sibling"},full,"danger-full-access",false);
    await execute("spawn_agent",{cwd,task:"narrow sibling",access:"read-only"},full,"read-only",false);
    assert.equal(client.elicitations.length,0);
  } finally { await client.close();await rm(fixture.root,{recursive:true,force:true}); }
});

promise("manual stop closes a live worker stream without a wait, resume requires controller input", async () => {
  const fixture=await prepareInstallation(mock);
  const client=await launchBroker(fixture);
  try {
    const job=await client.spawn("alpha","[[mock:thinking]] manual stop test");
    const held=await mock.waitFor(r=>r.userText.includes("[[mock:thinking]] manual stop test"),WAIT_MS,"thinking stream");
    await stop(fixture.home,"test-thread");
    const until=Date.now()+5000;
    while(!held.closed && Date.now()<until) await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(held.closed,true);
    assert.equal((await client.wait(job.agentId)).status,"interrupted");
    const offset=mock.requests.length;
    await submit(fixture.home,"test-thread","continue",{turn_id:"next-turn"});
    const meta=envelope("test-thread","max","next-turn");
    assert.equal((await client.call("routes",{},meta)).enabled,true);
    await new Promise(r=>setTimeout(r,350));
    assert.equal(mock.requests.length,offset);
    await client.call("send",{agentId:job.agentId,message:"[[reply:resumed]]"},meta);
    assert.equal((await client.wait(job.agentId)).output,"mock final: resumed");
  } finally { await client.close();await rm(fixture.root,{recursive:true,force:true}); }
});

promise("saved workers are controller-private and require fresh permissions to reuse", async () => {
  const fixture=await inheritanceFixture();
  const cwd=fixture.workspace;
  const full=hostMeta(cwd,"full");
  const args={cwd,name:"parser",owns:["src/parser.ts"],task:"first assignment [[reply:initial]]"};
  let client=await launchBroker(fixture);
  try {
    const job=await client.call("spawn_agent",args,full);
    assert.equal((await client.wait(job.agentId)).status,"completed");
    await client.close();
    const offset=mock.responseRequests().length;
    client=await launchBroker(fixture);
    await submit(fixture.home,"unrelated","/broker on");
    const other=envelope("unrelated");
    assert.deepEqual((await client.call("list_agents",{},other)).agents,[]);
    assert.deepEqual((await client.call("list_agents",{},{})).agents,[]);
    for (const [tool,params] of [
      ["send",{agentId:job.agentId,message:"not authorized"}],
      ["wait_agent",{agentIds:[job.agentId],timeoutMs:0}],
      ["interrupt_agent",{agentId:job.agentId}],
    ]) await assert.rejects(client.call(tool,params,other),/wrong_team/);
    const auto=hostMeta(cwd,"auto");
    assert.equal((await client.call("list_agents",{},auto)).agents.length,0);
    const saved=(await client.call("list_agents",{history:true},auto)).agents[0];
    assert.equal(saved.restored,true);
    assert.equal(saved.sandbox,undefined,"prior full access must never be a saved permission");
    assert.equal(mock.responseRequests().length,offset);
    const again=await client.call("spawn_agent",{...args,task:"second assignment [[reply:again]]"},auto);
    assert.equal(again.agentId,job.agentId);
    assert.equal(again.reused,true);
    assert.equal((await client.wait(again.agentId)).output,"mock final: again");
    const resumed=mock.responseRequests().at(-1);
    assert.match(resumed.rawBody,/first assignment/);
    assert.equal(resumed.turn.sandbox_mode,"workspace-write");
    assert.equal(resumed.turn.auto_review_enabled,true);
    const fresh=await client.call("spawn_agent",{...args,reuse:false},auto);
    assert.notEqual(fresh.agentId,job.agentId);
    await client.wait(fresh.agentId);
  } finally {
    await client.close();
    await rm(fixture.root,{recursive:true,force:true});
  }
});

promise("a restart never replays queued input, including an unstarted dependent", async () => {
  const fixture=await prepareInstallation(mock);
  let client=await launchBroker(fixture);
  try {
    const {agents}=await client.call("spawn_agent",{cwd:fixture.workspace,tasks:[
      {name:"held",task:"[[mock:hold]] restart-no-replay"},
      {name:"dependent",task:"DO_NOT_REPLAY_JOB",dependsOn:["held"]},
    ]});
    await mock.waitFor(r=>r.userText.includes("restart-no-replay"),WAIT_MS,"silent owner");
    assert.equal(agents[1].status,"queued");
    await client.call("send",{agentId:agents[0].agentId,message:"DO_NOT_REPLAY_FOLLOWUP"});
    await client.close();
    const offset=mock.responseRequests().length;
    client=await launchBroker(fixture);
    const saved=(await client.call("list_agents")).agents;
    assert.equal(saved.length,1);
    assert.equal(saved[0].agentId,agents[0].agentId);
    assert.equal(saved[0].status,"interrupted");
    assert.equal(saved[0].pendingMessages,undefined);
    await new Promise(resolve=>setTimeout(resolve,300));
    assert.equal(mock.responseRequests().length,offset);
    await client.call("send",{agentId:saved[0].agentId,message:"explicit task [[reply:ok]]"});
    assert.equal((await client.wait(saved[0].agentId)).status,"completed");
    assert.doesNotMatch(mock.responseRequests().at(-1).rawBody,/DO_NOT_REPLAY/);
  } finally {
    await client.close();
    await rm(fixture.root,{recursive:true,force:true});
  }
});

promise("uncollected terminal results survive restart, drain once and never start work by themselves", async () => {
  const fixture=await prepareInstallation(mock);
  let client=await launchBroker(fixture);
  try {
    const a=await client.call("spawn_agent",{cwd:fixture.workspace,task:"[[reply:durable-unread]]"});
    let snap;
    for (let i=0;i<100;i++){
      snap=(await client.call("list_agents")).agents.find(x=>x.agentId===a.agentId);
      if(snap?.unreadResult) break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.equal(snap?.unreadResult,true);
    const before=mock.responseRequests().length;
    await client.close();
    client=await launchBroker(fixture);
    const record=(await client.call("list_agents")).agents[0];
    assert.equal(record.agentId,a.agentId);
    assert.equal(record.restored,true);
    assert.equal(record.unreadResult,true);
    assert.equal((await client.wait(a.agentId)).output,"mock final: durable-unread");
    assert.equal((await client.call("list_agents")).agents.length,0);
    assert.equal((await client.call("list_agents",{history:true})).agents[0].agentId,a.agentId);
    assert.equal(mock.responseRequests().length,before);
  } finally {await client.close();await rm(fixture.root,{recursive:true,force:true});}
});

function imageDataUrls(value, found = []) {
  if (typeof value === "string") {
    if (/^data:image\/[^;]+;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) found.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) imageDataUrls(item, found);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) imageDataUrls(item, found);
  }
  return found;
}

promise("real view_image output uses an auth-scoped digest cache across follow-ups and access levels", async () => {
  const imageMock = await startMockProvider();
  let fixture;
  let client;
  try {
    fixture = await prepareInstallation(imageMock);
    const config = JSON.parse(await readFile(fixture.configPath, "utf8"));
    config.routes.alpha.maxAccess = "workspace-write";
    config.routes.alpha.imageCache = "auto";
    config.routes.alpha.envHttpHeaders = { "X-Test-Tenant": "TEST_MOCK_TENANT" };
    await writeFile(fixture.configPath, JSON.stringify(config));
    const imagePath = path.join(fixture.workspace, "tiny-view-image.png");
    const png = Buffer.from(new Resvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">' +
      '<rect width="16" height="16" fill="#2563eb"/>' +
      '<circle cx="8" cy="8" r="4" fill="#f8fafc"/></svg>',
    ).render().asPng());
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await writeFile(imagePath, png);
    client = await launchBroker(fixture);
    const cacheHeader = "x-xinlab-image-cache";
    const relayHeader = "x-broker-relay";
    const cachedImage = /data:image\/[^;]+;base64,@sha256:[0-9a-f]{64}/;
    const task = `Inspect the local image. [[mock:image]] [[image:${imagePath}]]`;

    let offset = imageMock.responseRequests().length;
    const plain = await client.call("spawn_agent", {
      route: "alpha", task: "Plain text only. [[reply:text-only]]", cwd: fixture.workspace, access: "read-only",
    });
    assert.equal((await client.wait(plain.agentId)).output, "mock final: text-only");
    const plainRequests = imageMock.responseRequests().slice(offset);
    assert.ok(plainRequests.length > 0, "text-only worker made no provider request");
    assert.equal(plainRequests[0].headers[cacheHeader], undefined, "text-only request sent an image cache header");
    assert.equal(plainRequests[0].responseHeaders[cacheHeader], undefined, "text-only response sent ok-v1");

    offset = imageMock.responseRequests().length;
    const first = await client.call("spawn_agent", {
      route: "alpha", task, cwd: fixture.workspace, access: "read-only",
    });
    const firstDone = await client.wait(first.agentId);
    assert.equal(firstDone.status, "completed", JSON.stringify(firstDone));
    assert.equal(firstDone.output, "mock final: image-v1");
    assert.equal(firstDone.sandbox, "read-only");
    const firstTurn = imageMock.responseRequests().slice(offset);
    assert.ok(
      firstTurn.some((record) => record.tools.includes("view_image")),
      `view_image was not offered: ${firstTurn.map((record) => record.tools.join(",")).join(" | ")}`,
    );
    const firstImages = firstTurn.filter((record) => imageDataUrls(record.body).length > 0);
    assert.equal(firstImages.length, 1, "view_image output must be sent once before caching");
    const firstImage = firstImages[0];
    assert.equal(firstImage.headers[cacheHeader], "v1");
    assert.equal(firstImage.responseHeaders[cacheHeader], "ok-v1");
    assert.equal(firstImage.authorization, `Bearer ${ROUTES.alpha.secret}`);
    assert.equal(firstImage.headers[relayHeader], undefined);
    assert.ok(!firstImage.rawBody.includes("@sha256:"), "the first image POST was already reduced");
    const urls = [...new Set(imageDataUrls(firstImage.body))];
    assert.equal(urls.length, 1, "expected one view_image data URL in the first image POST");
    const fullImage = urls[0];
    const comma = fullImage.indexOf(",");
    const prefix = fullImage.slice(0, comma + 1);
    const base64 = fullImage.slice(comma + 1);
    assert.match(prefix, /^data:image\/[^;]+;base64,$/);
    assert.match(base64, /^[A-Za-z0-9+/]+={0,2}$/);
    assert.equal(base64.length % 4, 0, "view_image output must be standard padded Base64");
    const digest = createHash("sha256").update(base64, "ascii").digest("hex");
    const reference = `${prefix}@sha256:${digest}`;
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.ok(firstImage.rawBody.includes(fullImage));
    const afterFirstRoutes = await client.call("routes");
    assert.equal(afterFirstRoutes.routes.find((route) => route.id === "alpha")?.imageCache?.status, "supported");

    offset = imageMock.responseRequests().length;
    const plainAfterCache = await client.call("spawn_agent", {
      route: "alpha", task: "Still text only. [[reply:text-after-cache]]", cwd: fixture.workspace, access: "read-only",
    });
    assert.equal((await client.wait(plainAfterCache.agentId)).output, "mock final: text-after-cache");
    const afterCacheRequests = imageMock.responseRequests().slice(offset);
    assert.ok(afterCacheRequests.length > 0, "post-cache text-only worker made no provider request");
    assert.equal(
      afterCacheRequests[0].headers[cacheHeader], undefined,
      "text-only request after cache activation sent an image cache header",
    );
    assert.equal(
      afterCacheRequests[0].responseHeaders[cacheHeader], undefined,
      "text-only response after cache activation carried ok-v1",
    );

    offset = imageMock.responseRequests().length;
    await client.call("send", {
      agentId: first.agentId, message: "Describe it again. [[reply:image-followup]]",
    });
    const followUpDone = await client.wait(first.agentId);
    assert.equal(followUpDone.status, "completed", JSON.stringify(followUpDone));
    assert.equal(followUpDone.output, "mock final: image-followup");
    const followUpRequests = imageMock.responseRequests().slice(offset);
    const followUpImage = followUpRequests.find((record) => record.rawBody.includes("@sha256:"));
    assert.ok(followUpImage, "follow-up did not include cached image history");
    assert.equal(followUpImage.headers[cacheHeader], "v1");
    assert.equal(followUpImage.responseHeaders[cacheHeader], "ok-v1");
    assert.ok(followUpImage.rawBody.includes(reference), `follow-up did not use ${reference}`);
    assert.deepEqual(imageDataUrls(followUpImage.body), [], "follow-up resent the full image data");
    assert.ok(
      followUpRequests.every((record) => !record.rawBody.includes(fullImage)),
      "follow-up included the full image data",
    );

    offset = imageMock.responseRequests().length;
    const second = await client.call("spawn_agent", {
      route: "alpha", task, cwd: fixture.workspace, access: "workspace-write",
    });
    assert.notEqual(second.agentId, first.agentId);
    const secondDone = await client.wait(second.agentId);
    assert.equal(secondDone.status, "completed", JSON.stringify(secondDone));
    assert.equal(secondDone.output, "mock final: image-v1");
    assert.equal(secondDone.sandbox, "workspace-write");
    const secondTurn = imageMock.responseRequests().slice(offset);
    assert.ok(
      secondTurn.every((record) => imageDataUrls(record.body).length === 0),
      "a second access sharing the same auth resent the full image",
    );
    const secondImage = secondTurn.find((record) => record.rawBody.includes("@sha256:"));
    assert.ok(secondImage, "the second access did not reuse the auth-scoped digest");
    assert.equal(secondImage.headers[cacheHeader], "v1");
    assert.equal(secondImage.responseHeaders[cacheHeader], "ok-v1");
    assert.ok(secondImage.rawBody.includes(reference), "the second access used a different digest");
    assert.ok(!secondImage.rawBody.includes(fullImage));

    for (const record of imageMock.requests) {
      assert.ok(record.path.startsWith("/alpha/"), `unexpected upstream path ${record.path}`);
      assert.equal(record.headers[relayHeader], undefined, "internal x-broker-relay reached upstream");
      assert.deepEqual(
        Object.keys(record.headers).filter((name) => name.startsWith("x-broker-")),
        [],
        "an internal broker header reached upstream",
      );
      assert.ok(!record.rawBody.includes(ROUTES.alpha.secret), "route credential leaked into request body");
      assert.ok(!record.rawBody.includes(ROUTES.beta.secret), "unused route credential reached upstream");
      for (const [name, value] of Object.entries(record.headers)) {
        if (name === "authorization") continue;
        const headerText = Array.isArray(value) ? value.join("\n") : String(value);
        assert.ok(!headerText.includes(ROUTES.alpha.secret), `route credential leaked in ${name}`);
        assert.ok(!headerText.includes(ROUTES.beta.secret), `route beta credential leaked in ${name}`);
      }
      if (!imageDataUrls(record.body).length && !cachedImage.test(record.rawBody)) {
        assert.equal(record.headers[cacheHeader], undefined, "text-only request sent an image cache header");
        assert.equal(record.responseHeaders?.[cacheHeader], undefined, "text-only response carried ok-v1");
      }
    }
    for (const record of imageMock.responseRequests()) {
      assert.equal(record.authorization, `Bearer ${ROUTES.alpha.secret}`, "upstream auth changed");
      assert.equal(record.headers["x-test-tenant"], "local-test-tenant");
    }
    // Changing the transport policy must also apply to a resumed old runtime.
    await client.close();
    config.routes.alpha.imageCache = "off";
    await writeFile(fixture.configPath, JSON.stringify(config));
    client = await launchBroker(fixture);
    offset = imageMock.responseRequests().length;
    await client.call("send", { agentId:first.agentId, message:"Again. [[reply:resumed-plain]]" });
    assert.equal((await client.wait(first.agentId)).output, "mock final: resumed-plain");
    const resumed = imageMock.responseRequests().slice(offset);
    assert.ok(resumed.some(record => record.rawBody.includes(fullImage)));
    assert.ok(resumed.every(record => !record.headers[cacheHeader] && !record.headers[relayHeader]));
    assert.equal((await client.call("routes")).routes[0].imageCache.status, "off");
  } finally {
    await client?.close();
    await imageMock.close();
    if (fixture) await rm(fixture.root, { recursive: true, force: true });
  }
});
