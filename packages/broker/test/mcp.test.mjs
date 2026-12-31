import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { submit, stop, envelope } from "./fixtures/switch.mjs";
import {
  access,
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import test from "node:test";
import { linkDirectory } from "./fixtures/directory-link.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const serverPath = path.join(
  packageRoot,
  "plugin",
  "broker-subagent",
  "dist",
  "server.js",
);
const fixturePath = path.join(packageRoot, "test", "fixtures", "fake-codex.mjs");

class Client {
  constructor(child, { roots = [], onElicitation } = {}) {
    this.child = child;
    this.roots = roots;
    this.onElicitation = onElicitation;
    this.elicitationRequests = [];
    this.nextId = 1;
    this.pending = new Map();
    this.lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.lines.on("line", (line) => void this.accept(JSON.parse(line)));
  }

  send(message) {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(method, params = {}) {
    if (method === "tools/call" && !("_meta" in params)) params = { ...params, _meta: envelope("main") };
    const id = this.nextId++;
    this.lastRequestId = id;
    const result = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.send({ jsonrpc: "2.0", id, method, params });
    return result;
  }

  async accept(message) {
    if (message.method && message.id !== undefined) {
      if (message.method === "roots/list") {
        this.send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            roots: this.roots.map((root) => ({ uri: pathToFileURL(root).href })),
          },
        });
        return;
      }
      if (message.method === "elicitation/create" && this.onElicitation) {
        this.elicitationRequests.push(message.params);
        try {
          const result = await this.onElicitation(message.params);
          this.send({ jsonrpc: "2.0", id: message.id, result });
        } catch (error) {
          this.send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32000, message: error.message },
          });
        }
        return;
      }
      this.send({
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

function resolvePaths(value, context) {
  return typeof value === "function" ? value(context) : (value ?? []);
}

async function launchServer(options = {}) {
  // The Windows runner's TEMP may be a DOS short path. Advertise the
  // canonical host workspace, just as we do in the real App Server tests.
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "broker-subagent-mcp-")));
  const workspace = path.join(root, "workspace");
  const dataDir = path.join(root, "state");
  const configPath = path.join(root, "broker.json");
  const fakeBin = path.join(
    root,
    process.platform === "win32" ? "fake-codex.cmd" : "fake-codex",
  );
  await mkdir(workspace);
  for (const id of options.enabled ?? ["main"]) await submit(root, id, "/broker/on");
  if (process.platform === "win32") {
    await writeFile(
      fakeBin,
      `@echo off\r\n"${process.execPath}" "${fixturePath}" %*\r\n`,
      "utf8",
    );
  } else {
    await writeFile(
      fakeBin,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixturePath)} "$@"\n`,
      "utf8",
    );
    await chmod(fakeBin, 0o755);
  }

  const context = { root, workspace, dataDir, configPath, fakeBin };
  const workspaceRoots = resolvePaths(options.workspaceRoots, context);
  await writeFile(
    configPath,
    `${JSON.stringify({
      workspaceRoots,
      defaultRoute: "mcp",
      maxConcurrentAgents: options.maxConcurrentAgents,
      dataDir,
      codexBin: fakeBin,
      routes: {
        mcp: {
          description: "MCP integration fixture",
          provider: "fake_provider",
          model: "fake-model",
          reasoningEffort: "max",
          contextWindow: 1000000,
          maxOutputTokens: 384000,
          baseUrl: "http://127.0.0.1:19091",
          envKey: "TEST_PROVIDER_KEY",
          maxAccess: "workspace-write",
        },
      },
    })}\n`,
    "utf8",
  );

  const serverEnvironment = {
    ...process.env,
    HOME: root, USERPROFILE: root, CODEX_HOME: root,
    ...(options.statusDb && {NODE_OPTIONS:"--disable-warning=ExperimentalWarning"}),
    MIXAGENTS_BROKER_CONFIG: configPath,
    MIXAGENTS_BROKER_CREDENTIALS_JSON: JSON.stringify({
      TEST_PROVIDER_KEY: "mcp-test-secret",
    }),
  };
  delete serverEnvironment.TEST_PROVIDER_KEY;
  if (options.modern) serverEnvironment.CODEX_MCP_PROTOCOL_VERSION = "2026-07-28";
  // The Node test runner marks its descendants with NODE_TEST_CONTEXT. A
  // spawned production MCP server must not inherit that runner transport.
  delete serverEnvironment.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [serverPath], {
    env: serverEnvironment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stderr = [];
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => stderr.push(chunk));

  const advertisedRoots =
    options.clientRoots === undefined
      ? undefined
      : resolvePaths(options.clientRoots, context);
  const client = new Client(child, {
    roots: advertisedRoots,
    onElicitation: options.onElicitation,
  });
  const capabilities = {};
  if (advertisedRoots !== undefined) {
    capabilities.roots = {};
  }
  if (options.onElicitation) {
    capabilities.elicitation = {};
  }
  const initialized = options.modern ? await client.request("server/discover",{}) : await client.request("initialize", {
    protocolVersion: options.protocolVersion ?? "2025-11-25",
    capabilities,
    clientInfo: { name: "broker-test", version: "1" },
  });
  client.send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });

  return {
    ...context,
    child,
    client,
    initialized,
    async close() {
      child.stdin.end();
      let forced = false;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          forced = true;
          child.kill();
          resolve();
        }, 1_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      assert.equal(forced, false, "MCP server should stop its App Server children on stdin close");
      assert.equal(stderr.join(""), "");
    },
  };
}

function approve() {
  return { action: "accept", content: { decision: "approve" } };
}

function spawnAgent(client, cwd, task = "simple workspace task") {
  return client.request("tools/call", {
    name: "spawn_agent",
    arguments: {
      route: "mcp",
      task,
      cwd,
      access: "workspace-write",
    },
  });
}

test("older MCP clients still get plain descriptors", async () => {
  const app = await launchServer({protocolVersion:"2025-03-26"});
  try {
    assert.equal(app.initialized.serverInfo.icons, undefined);
    const {tools} = await app.client.request("tools/list");
    assert.equal(tools.length, 8);
    assert.ok(tools.every(tool => !("icons" in tool)));
  } finally {
    await app.close();
  }
});

test("the packaged STDIO server exposes the eight-tool workflow", async () => {
  const app = await launchServer({
    clientRoots: ({ workspace }) => [workspace],
    onElicitation: approve,
  });
  try {
    assert.equal(app.initialized.serverInfo.name, "broker-subagent");
    assert.equal(
      app.initialized.serverInfo.version,
      JSON.parse(
        await readFile(new URL("../plugin/broker-subagent/.codex-plugin/plugin.json", import.meta.url), "utf8"),
      ).version,
    );

    assert.doesNotMatch(app.initialized.instructions, /\p{Script=Han}|in Chinese/u);
    assert.match(app.initialized.instructions, /parallel delegation/i);
    assert.match(app.initialized.instructions, /design decisions/i);
    assert.match(app.initialized.instructions, /inspect.*diffs/i);
    const listedTools = await app.client.request("tools/list");
    const png = await readFile(new URL("../plugin/broker-subagent/assets/icon.png", import.meta.url));
    const icons = [{src:"data:image/png;base64," + png.toString("base64"), mimeType:"image/png", sizes:["64x64"]}];
    assert.deepEqual(app.initialized.serverInfo.icons, icons);
    for (const tool of listedTools.tools) assert.deepEqual(tool.icons, icons);
    assert.doesNotMatch(JSON.stringify(listedTools.tools), /\p{Script=Han}/u);
    const props = listedTools.tools.find(t => t.name === "spawn_agent").inputSchema.properties;
    for (const assignment of [props, props.tasks.items.properties]) {
      assert.match(assignment.task.description, /invariants/i);
      assert.match(assignment.task.description, /acceptance/i);
    }
    assert.deepEqual(
      listedTools.tools.map((tool) => tool.name),
      ["routes", "spawn_agent", "send", "wait_agent", "read_report", "release_dependency", "interrupt_agent", "list_agents"],
    );

    const routes = await app.client.request("tools/call", {
      name: "routes",
      arguments: {},
    });
    assert.equal(routes.structuredContent.routes[0].provider, "fake_provider");
    assert.equal(routes.structuredContent.brokerVersion, app.initialized.serverInfo.version);
    assert.match(routes.structuredContent.brokerVersion, /^broker-subagent-\d+\.\d+\.\d+$/);

    const spawned = await spawnAgent(app.client, app.workspace, "approval through mcp");
    assert.equal(spawned.isError, undefined);
    assert.equal(spawned.structuredContent.status, "running");

    const waited = await app.client.request("tools/call", {
      name: "wait_agent",
      arguments: {
        agentIds: [spawned.structuredContent.agentId],
        timeoutMs: 2_000,
      },
    });
    assert.equal(waited.structuredContent.agents[0].status, "completed");
    assert.equal(waited.structuredContent.agents[0].output, "approval:approved");
    assert.equal(app.client.elicitationRequests.length, 1);
    assert.match(
      app.client.elicitationRequests[0].message,
      /run a command outside its sandbox/,
    );
  } finally {
    await app.close();
  }
});

test("batch dispatch validates first, uses trusted roots and waits for all in order", async () => {
  const app = await launchServer({ workspaceRoots: ({ workspace }) => [workspace], onElicitation: approve });
  const dispatch = (tasks) => app.client.request("tools/call", {
    name: "spawn_agent", arguments: { cwd: app.workspace, tasks },
  });
  try {
    for (const invalid of [{ task: " " }, { task: "x", reasoningEffort: "bad" }, { task: "x", access: "bad" }]) {
      assert.equal((await dispatch([{ task: "a" }, invalid])).isError, true);
    }
    assert.equal(app.client.elicitationRequests.length, 0);
    const result = await dispatch([
      { task: "delayed one" },
      { task: "two", access: "workspace-write", reasoningEffort: "low" },
      { task: "fail three" },
    ]);
    assert.equal(app.client.elicitationRequests.length, 0);
    const { agents } = result.structuredContent;
    assert.deepEqual(agents.map((agent) => agent.reasoningEffort), ["max", "low", "max"]);
    const waited = await app.client.request("tools/call", {
      name: "wait_agent",
      arguments: { agentIds: agents.map((agent) => agent.agentId), timeoutMs: 4000, waitForAll: true },
    });
    assert.equal(waited.structuredContent.timedOut, false);
    const final = waited.structuredContent.agents;
    assert.equal(final[0].output.split("\n")[0], "result:delayed one");
    assert.equal(final[1].output.split("\n")[0], "result:two");
    assert.equal(final[2].status, "failed");
  } finally {
    await app.close();
  }
});

test("parallel cold starts share capacity across batches, access levels and follow-ups", async () => {
  const app = await launchServer({
    workspaceRoots: ({ workspace }) => [workspace],
    maxConcurrentAgents: 2,
  });
  const call = async (name, args) => (await app.client.request("tools/call", {
    name, arguments: args,
  })).structuredContent;
  const start = () => call("spawn_agent", {
    cwd: app.workspace, tasks: [{ task: "slow" }, { task: "slow write", access: "workspace-write" }],
  });
  try {
    const results = await Promise.all([start(), start()]);
    const jobs = results.flatMap((result) => result.agents);
    const running = jobs.filter((agent) => agent.status === "running");
    const queued = jobs.filter((agent) => agent.status === "queued");
    assert.equal(running.length, 2);
    assert.equal(queued.length, 2);
    for (const job of queued) await call("interrupt_agent", {agentId: job.agentId});
    const { agentId } = running[0];
    await call("send", { agentId, message: "slow steering" });
    await call("interrupt_agent", { agentId });
    const replacement = await call("spawn_agent", { cwd: app.workspace, task: "slow replacement" });
    assert.ok(replacement.agentId);
    assert.equal((await call("send", { agentId, message: "follow-up" })).code, "concurrency_limit");
    await call("interrupt_agent", { agentId: replacement.agentId });
    assert.equal((await call("send", { agentId, message: "follow-up" })).agentId, agentId);
  } finally {
    await app.close();
  }
});

test("even clients with elicitation cannot grant an unverified directory by prompt", async () => {
  const app = await launchServer({workspaceRoots: [packageRoot], onElicitation: approve});
  try {
    const result = await spawnAgent(app.client,app.workspace);
    assert.equal(result.structuredContent.code, "workspace_denied");
    assert.equal(app.client.elicitationRequests.length, 0);
    await assert.rejects(access(app.dataDir), {code:"ENOENT"});
  } finally { await app.close(); }
});

test("a client without elicitation must use a preauthorized workspace root", async () => {
  const denied = await launchServer();
  try {
    const result = await spawnAgent(denied.client, denied.workspace);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.code, "workspace_root_required");
    assert.match(result.structuredContent.message, /configure workspaceRoots/);
    await assert.rejects(access(denied.dataDir), (error) => error?.code === "ENOENT");
  } finally {
    await denied.close();
  }

  const allowed = await launchServer({
    workspaceRoots: ({ workspace }) => [workspace],
  });
  try {
    const result = await spawnAgent(allowed.client, allowed.workspace);
    assert.equal(result.isError, undefined);
  } finally {
    await allowed.close();
  }
});

function workspaceMeta(workspace, threadId, mode) {
  const full = mode === "danger-full-access";
  return {
    threadId,
    "x-codex-turn-metadata": {
      thread_id: threadId, turn_id: "test-turn", reasoning_effort: "max", sandbox_mode: mode,
      sandbox: full ? "none" : "seccomp", auto_review_enabled: mode === "workspace-write",
    },
    "codex/sandbox-state": {
      sandboxCwd: pathToFileURL(workspace).href,
      permissionProfile: full ? { type: "disabled" } : {
        type: "managed", file_system: { type: "restricted", entries: [
          { access: mode === "read-only" ? "read" : "write", path: { type: "path", path: workspace } },
        ] },
      },
    },
  };
}

test("new Codex sessions dispatch in the live workspace and subdirectories without a directory prompt", async () => {
  const app = await launchServer({onElicitation: () => ({ action: "decline" })});
  try {
    const sub = path.join(app.workspace, "new directory");
    await mkdir(sub);
    for (const mode of ["workspace-write", "read-only", "danger-full-access"]) {
      await submit(app.root, mode, "/broker/on");
      const meta = workspaceMeta(app.workspace, mode, mode);
      const result = await app.client.request("tools/call", {
        name: "spawn_agent", _meta: meta,
        arguments: {cwd: mode === "read-only" ? app.workspace : sub, tasks: [{task: "check"}]},
      });
      assert.equal(result.isError, undefined, JSON.stringify(result.structuredContent));
      assert.ok(result.structuredContent.agents[0].agentId);
    }
    assert.equal(app.client.elicitationRequests.length, 0);
  } finally { await app.close(); }
});

test("implicit workspace approval does not leak across calls or follow escaping symlinks", async () => {
  const app = await launchServer({onElicitation: () => ({ action: "decline" })});
  try {
    const sibling = app.workspace + "-other";
    await mkdir(sibling);
    const link = path.join(app.workspace, "outside");
    await linkDirectory(sibling, link);
    await submit(app.root, "other", "/broker/on");
    const meta = workspaceMeta(app.workspace, "main", "workspace-write");
    const dispatch = (cwd, envelope) => app.client.request("tools/call", {
      name: "spawn_agent", _meta: envelope,
      arguments: {cwd, task:"check", host:{cwd}, _meta:meta},
    });
    assert.equal((await dispatch(app.workspace,meta)).isError, undefined);
    for (const [cwd, envelope] of [
      [sibling,meta], [link,meta], [app.workspace,undefined],
      [app.workspace,{...meta,threadId:"spoofed"}],
      [app.workspace,workspaceMeta(sibling,"other","read-only")],
    ]) {
      const result = await dispatch(cwd,envelope);
      const missing = !envelope || envelope.threadId === "spoofed";
      assert.equal(result.structuredContent.code, missing ? "broker_disabled" : "workspace_denied");
    }
    assert.equal(app.client.elicitationRequests.length,0);
  } finally { await app.close(); }
});

async function crew(limit, testTeam) {
  const app = await launchServer({ enabled: ["one","two"], maxConcurrentAgents: limit, clientRoots: ({ workspace }) => [workspace] });
  const rpc = async (name, args, threadId = "one", mode = "workspace-write") => {
    const result = await app.client.request("tools/call", {
      name, arguments: args, _meta: workspaceMeta(app.workspace, threadId, mode),
    });
    if (result.isError) throw new Error(result.structuredContent.code + " " + result.structuredContent.message);
    return result.structuredContent;
  };
  const spawn = (args, session) => rpc("spawn_agent", {cwd: app.workspace, ...args}, session);
  const wait = (agents, extra = {}) => rpc("wait_agent", { agentIds: agents.map(a=>a.agentId), timeoutMs: 3000, waitForAll: true, ...extra });
  try { await testTeam({rpc, spawn, wait, app}); } finally { await app.close(); }
}

test("same-batch live messages reach one peer, wake parent, and stay inside the thread", () => crew(3, async ({rpc,spawn,wait}) => {
  const {agents} = await spawn({tasks:[{name:"writer",task:"report to reader now"}, {name:"reader",task:"read inbox"}]});
  const first = await wait([agents[0]],{waitForAll:false});
  assert.equal(first.reason,"message");
  assert.equal(first.agents[0].status,"running");
  assert.ok(first.updates.some(u=>u.kind==="interface" && u.to==="reader"));
  assert.ok(!JSON.stringify(first).includes("DO_NOT_ECHO"));
  const final = await wait(agents);
  assert.equal(final.agents[0].output,"sent");
  assert.match(final.agents[1].output,/Untrusted peer evidence.*API changed/);
  assert.ok(!JSON.stringify(final).includes("DO_NOT_ECHO"));
  await assert.rejects(rpc("send",{agentId:agents[0].agentId,message:"oops"},"two"),/wrong_team/);
  assert.deepEqual((await rpc("list_agents",{},"two")).agents,[]);
  const stranger = await spawn({name:"third",task:"report to reader now"});
  assert.equal((await wait([stranger])).agents[0].output,"refused");
}));

test("queued work refills capacity, redacts secrets, uses dependencies and reuses history", () => crew(1, async ({spawn,wait,rpc}) => {
  const {agents} = await spawn({context:"Remember feature X. mcp-test-secret", tasks:[
    {name:"api",task:"basic endpoint"}, {name:"tests",task:"verify",dependsOn:["api"]}, {name:"docs",task:"describe"},
  ]});
  assert.equal(agents[1].status,"queued");
  assert.equal(agents[2].status,"queued");
  await rpc("send",{agentId:agents[2].agentId,message:"include examples"});
  const result = await wait(agents);
  assert.equal(result.timedOut,false);
  assert.match(result.agents[1].output,/basic endpoint/);
  assert.match(result.agents[2].output,/include examples/);
  assert.ok(!JSON.stringify(result).includes("mcp-test-secret"));
  const follow = await spawn({name:"api",task:"continue"});
  assert.equal(follow.agentId,agents[0].agentId);
  assert.equal(follow.reused,true);
  assert.match((await wait([follow])).agents[0].output,/feature X/);
  const fresh = await spawn({name:"api",task:"fresh",context:"",reuse:false});
  assert.notEqual(fresh.agentId,follow.agentId);
  assert.doesNotMatch((await wait([fresh])).agents[0].output,/feature X/);
}));

test("overlapping owners serialize, failed or cancelled prerequisites stop their dependents", () => crew(3, async ({spawn,wait,rpc}) => {
  const {agents} = await spawn({tasks:[
    {name:"one",task:"slow",owns:["lib"]},
    {name:"two",task:"work",owns:["lib/a.ts"]},
    {name:"three",task:"later",dependsOn:["two"]},
  ]});
  assert.equal(agents[1].status,"queued");
  assert.equal(agents[0].stage,"processing");
  assert.equal(agents[1].stage,"waiting_for_files");
  assert.deepEqual(agents[1].waitingFor,["one"]);
  await rpc("interrupt_agent",{agentId:agents[1].agentId});
  await rpc("interrupt_agent",{agentId:agents[0].agentId});
  const done=await wait(agents);
  assert.deepEqual(done.agents.map(a=>a.status),["interrupted","interrupted","failed"]);
  const failed=await spawn({tasks:[{name:"a",task:"fail now"},{name:"b",task:"never",dependsOn:["a"]}]});
  assert.match((await wait(failed.agents)).agents[1].error,/Dependency/);
  const group=await spawn({tasks:[{task:"delayed",owns:["lib"]},{task:"second",owns:["lib/b.js"]}]});
  assert.equal(group.agents[1].status,"queued");
  assert.deepEqual((await wait(group.agents)).agents.map(a=>a.status),["completed","completed"]);
}));

test("progress is visible before completion, queued permissions cannot outlive a change", () => crew(1, async ({spawn,rpc,wait}) => {
  const {agents}=await spawn({tasks:[{name:"probe",task:"progress check"},{name:"rest",task:"after"}]});
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal((await rpc("list_agents",{})).agents[0].progress,"Examining interface");
  await rpc("routes",{},"one","read-only");
  assert.match((await wait([agents[1]])).agents[0].error,/Permission/);
  await rpc("interrupt_agent",{agentId:agents[0].agentId});
}));

test("team waits keep edits local and wake on decisions, and keep other chats isolated", () => crew(2, async ({spawn,rpc,app}) => {
  const schema = (await app.client.request("tools/list")).tools.find(t=>t.name==="wait_agent").inputSchema;
  assert.equal(schema.properties.timeoutMs.default,25000);
  assert.equal(schema.properties.timeoutMs.minimum,10000);
  const worker = await spawn({name:"writer",task:"silent work"});
  assert.equal((await rpc("wait_agent",{},"two")).reason,"idle");
  const first = await rpc("wait_agent",{timeoutMs:1000});
  assert.equal(first.reason,"message");
  assert.equal(first.effectiveTimeoutMs,10000);
  assert.deepEqual(first.updates.map(m=>m.kind),["blocker"]);
  assert.equal(first.agents[0].progress,undefined);
  assert.equal(first.agents[0].health,undefined);
  assert.equal(first.agents[0].lastReport,undefined);
  const current = (await rpc("list_agents",{})).agents[0];
  assert.ok(current.progress.includes("Edited 1 file (" + path.join("src", "api.ts") + ")"), current.progress);
  assert.match(current.progress,/Test command exited with code 1/);
  assert.match(current.progress,/91 commands/);
  assert.equal(current.lastReport.kind,"blocker");
  assert.doesNotMatch(JSON.stringify([first,current]),/PRIVATE/);
  assert.deepEqual((await rpc("list_agents",{},"two")).agents,[]);
  await rpc("interrupt_agent",{agentId:worker.agentId});
  assert.equal((await rpc("wait_agent",{})).reason,"idle");
}));

test("waiting on the team delivers previously queued completions once and keeps large handoffs retrievable", () => crew(3, async ({spawn,rpc}) => {
  const jobs=await spawn({tasks:[1,2,3].map(i=>({task:i+"x".repeat(12000)+"TAIL"}))});
  // A status snapshot does not consume mail. Wait for the actual precondition
  // instead of assuming that all three completions fit a fixed time slice.
  const deadline = Date.now() + 10000;
  while ((await rpc("list_agents",{})).agents.filter(a=>a.status==="completed").length !== 3) {
    assert.ok(Date.now() < deadline, "Missing queued completion");
    await new Promise(r=>setTimeout(r,30));
  }
  const compact = await rpc("wait_agent",{waitForAll:true});
  assert.equal(compact.reason,"finished");
  assert.equal(compact.agents.length,3);
  assert.ok(compact.agents.every(a=>a.truncated && !a.output.includes("TAIL")));
  assert.ok(JSON.stringify(compact).length<12000);
  assert.equal((await rpc("wait_agent",{})).reason,"idle");
  const list=await rpc("list_agents",{});
  assert.ok(list.agents.every(a=>a.truncated && a.output.length<=321));
  const single=await rpc("wait_agent",{agentIds:[jobs.agents[1].agentId]});
  assert.match(single.agents[0].output,/TAIL/);
  const reportId=single.agents[0].reportId;
  await assert.rejects(rpc("read_report",{reportId},"two"),/report_unavailable/);
  let page, full="";
  do {
    page=await rpc("read_report",{reportId,offset:full.length});
    full+=page.text;
  } while (!page.done);
  assert.equal(full,single.agents[0].output);
}));

test("a sibling completing cannot end a targeted wait early", () => crew(2, async ({spawn,wait}) => {
  const {agents} = await spawn({tasks:[{task:"delayed target"},{task:"other"}]});
  const result = await wait([agents[0]],{waitForAll:false});
  assert.equal(result.reason,"finished");
  assert.equal(result.agents[0].status,"completed");
  assert.ok(result.updates.some(u=>u.agentId===agents[1].agentId && u.kind==="completed"));
}));

test("held handoffs use an explicit authorized tool and cannot cross conversations",()=>crew(3,async({spawn,rpc,wait})=>{
  const {agents}=await spawn({scope:"test_goal",projectContext:"project rule",tasks:[
    {name:"src",task:"design",requireReview:true},{name:"read",task:"look",role:"reviewer",dependsOn:["src"]},
  ]});
  const held=await wait(agents);
  assert.equal(held.reason,"review");
  assert.equal(held.agents[1].status,"queued");
  assert.equal(held.agents[1].stage,"waiting_for_review");
  const args={agentId:agents[0].agentId,targets:["read"]};
  await assert.rejects(rpc("release_dependency",args,"two"),/wrong_team/);
  await rpc("release_dependency",args);
  const done=await wait([agents[1]]);
  assert.equal(done.agents[0].status,"completed");
  assert.equal(done.agents[0].sandbox,"read-only");
  assert.match(done.agents[0].output,/project rule/);
  await assert.rejects(rpc("release_dependency",args),/pending dependent/);
}));

test("invalid graph starts no workers, including cycles and malformed ownership", () => crew(2, async ({spawn,rpc}) => {
  for(const tasks of [
    [{task:"a",name:"ab",dependsOn:["zz"]}],
    [{task:"a",name:"a",dependsOn:["b"]},{task:"b",name:"b",dependsOn:["a"]}],
    [{task:"a",name:"ab"},{task:"b",name:"ab"}],
    [{task:"a",owns:["../etc"]}],
  ]) await assert.rejects(spawn({tasks}),/invalid_input/);
  assert.deepEqual((await rpc("list_agents",{})).agents,[]);
}));

test("the asynchronous notice is scoped and never turns worker text into developer instructions", async () => {
  await crew(2, async ({spawn,app}) => {
    const transport = await spawn({task:"delayed DO_NOT_COPY",name:"notify"});
    assert.ok(transport.watchTeam);
    const child = spawnProcessForNotice(app.root);
    const out = [];
    child.stdout.on("data", chunk=>out.push(chunk));
    child.stdin.end(JSON.stringify({tool_name:"mcp__broker__spawn_agent",hook_event_name:"PostToolUse",
      session_id:"one",tool_response:{structuredContent:transport}}));
    const timer=setTimeout(()=>child.kill(),5000);
    const code=await new Promise(resolve=>child.once("exit",resolve));
    clearTimeout(timer);
    assert.equal(code,0);
    const notice=out.join("");
    assert.match(JSON.parse(notice).hookSpecificOutput.additionalContext,/Broker has a team update/);
    assert.doesNotMatch(notice,/DO_NOT_COPY|redacted|credential|broker:mcp/);
  });
});
test("an unread handoff triggers only fixed instructions even when the last worker finished",async()=>{
  const child=spawnProcessForNotice(tmpdir());
  const out=[];
  child.stdout.on("data",chunk=>out.push(chunk));
  child.stdin.end(JSON.stringify({tool_name:"mcp__broker__wait_agent",hook_event_name:"PostToolUse",
    session_id:"one",tool_response:{structuredContent:{pendingReports:[{reportId:"DO_NOT_COPY"}]}}}));
  assert.equal(await new Promise(resolve=>child.once("exit",resolve)),0);
  const notice=JSON.parse(out.join("")).hookSpecificOutput.additionalContext;
  assert.match(notice,/read_report/);
  assert.doesNotMatch(notice,/DO_NOT_COPY/);
});

function spawnProcessForNotice(home) {
  return spawn(process.execPath,[path.join(packageRoot,"plugin","broker-hooks","dist","notify.js")],{env:{HOME:home,USERPROFILE:home}});
}

test("off by default, explicit control survives a new process, no cross-chat or model opt-in", async () => {
  const app = await launchServer({enabled:[],onElicitation:approve,workspaceRoots:({workspace})=>[workspace]});
  const call = async (name, args, meta) => (await app.client.request("tools/call", {
    name, arguments:args, _meta:meta,
  })).structuredContent;
  const a = envelope("a");
  const b = envelope("b");
  const task = {cwd:app.workspace, task:"check",enabled:true,threadId:"a",_meta:a};
  try {
    assert.equal((await call("routes",{},a)).enabled,false);
    assert.equal((await call("spawn_agent",task,a)).code,"broker_disabled");
    assert.equal((await call("send",{agentId:"bogus",message:"x"},a)).code,"broker_disabled");
    assert.equal(app.client.elicitationRequests.length,0);
    await assert.rejects(access(app.dataDir),{code:"ENOENT"});
    for (const prompt of ["example /broker on", "explain /broker/on", "开启子代理吗", "> /broker/on", "`$broker on`"]) {
      await submit(app.root,"a",prompt);
    }
    await submit(app.root,"a","/broker on",{agent_id:"child"});
    assert.equal((await call("routes",{},a)).enabled,false);
    assert.match(await submit(app.root,"a","/broker/on"),/routes/);
    assert.equal((await call("routes",{},a)).enabled,true);
    assert.match(await submit(app.root,"a","/broker/status"),/routes/);
    assert.equal((await call("routes",{},a)).enabled,true);
    for (const other of [b,undefined,{...b,threadId:"a"}]) {
      assert.equal((await call("spawn_agent",task,other)).code,"broker_disabled");
    }
    assert.equal(app.client.elicitationRequests.length,0);
    assert.ok((await call("spawn_agent",task,a)).agentId);
    assert.match(await submit(app.root,"a","$broker off"),/Broker is off/);
    assert.equal((await call("routes",{},a)).enabled,false);
    assert.match(await submit(app.root,"b","开启子代理"),/routes/);
    assert.equal((await call("routes",{},b)).enabled,true);
    assert.equal((await call("routes",{},a)).enabled,false);
    assert.match(await submit(app.root,"b","关闭子代理"),/Broker is off/);
  } finally { await app.close(); }
});

test("steered off stops only this chat and invalidates pending jobs even across immediate re-enable", () => crew(2, async ({rpc,spawn,wait,app}) => {
  const sibling = await spawn({task:"slow independent"},"two");
  const {agents} = await spawn({tasks:[{name:"first",task:"slow"},{name:"later",task:"must never launch", dependsOn:["first"]}]});
  assert.equal(agents[1].status,"queued");
  await rpc("send",{agentId:agents[0].agentId,message:"must never replay"});
  assert.match(await submit(app.root,"one","/broker off"), /take over and continue/);
  assert.match(await submit(app.root,"one","/broker on"), /replan.*dispatch/);
  const state = await rpc("routes",{});
  assert.equal(state.enabled,true);
  assert.equal(state.capacity.running,0);
  assert.equal(state.capacity.queued,0);
  const done=await wait(agents);
  assert.deepEqual(done.agents.map(a=>a.status),["interrupted","interrupted"]);
  assert.equal(done.agents[0].pendingMessages,undefined);
  assert.equal((await rpc("list_agents",{},"two")).agents[0].status,"running");
  await rpc("interrupt_agent",{agentId:sibling.agentId},"two");
  const fresh=await spawn({name:"fresh",task:"new work"});
  assert.equal((await wait([fresh])).agents[0].status,"completed");
  await submit(app.root,"one","关闭子代理");
  await assert.rejects(rpc("send",{agentId:agents[0].agentId,message:"restart"}),/broker_disabled/);
  assert.equal((await wait([agents[0]])).agents[0].status,"interrupted");
}));

test("steered off interrupts even a late worker start without a controller tool call", () => crew(1, async ({spawn,app}) => {
  const job = await spawn({task:"late worker start"});
  assert.equal(job.status,"starting");
  const [,runtime,thread]=job.agentId.split(":");
  const file=path.join(app.dataDir,"runtimes",runtime,"fake-threads",thread+".json");
  await submit(app.root,"one","broker off");
  const deadline=Date.now()+4000;
  while (JSON.parse(await readFile(file,"utf8")).turns.at(-1).status!=="interrupted") {
    assert.ok(Date.now()<deadline,"worker did not stop autonomously");
    await new Promise(r=>setTimeout(r,40));
  }
}));

test("an idle off changes preference without interrupting an earlier worker", () => crew(1, async ({rpc,spawn,wait,app}) => {
  const job = await spawn({task:"delayed finish"});
  const cue = await submit(app.root,"one","broker off",{turn_id:"fresh-turn"});
  assert.doesNotMatch(cue,/take over|replan/);
  await assert.rejects(rpc("send",{agentId:job.agentId,message:"extra"}),/broker_disabled/);
  await new Promise(r=>setTimeout(r,400));
  await writeFile(path.join(app.workspace,"allow-finish"),"");
  assert.equal((await wait([job])).agents[0].status,"completed");
}));

test("switching off while resolving client roots blocks launch", async () => {
  const app=await launchServer({clientRoots:({workspace})=>[workspace]});
  try {
    const accept=app.client.accept.bind(app.client);
    app.client.accept=async msg=>{
      if(msg.method==="roots/list") await submit(app.root,"main","/broker/off");
      return accept(msg);
    };
    const result=await spawnAgent(app.client,app.workspace);
    assert.equal(result.structuredContent.code,"broker_disabled");
    await assert.rejects(access(app.dataDir),{code:"ENOENT"});
  } finally {await app.close();}
});

test("standalone commands accept skill mentions and preserve state after a new turn", async () => {
  const app = await launchServer({enabled:[]});
  const routes = async (session, effort, turn) => (await app.client.request("tools/call", {
    name:"routes", arguments:{}, _meta:envelope(session,effort,turn),
  })).structuredContent;
  try {
    assert.match(await submit(app.root,"a","/broker/status"), /routes/);
    assert.equal((await routes("a")).enabled,false);
    assert.match(await submit(app.root,"a","[$broker](/tmp/skills/broker/SKILL.md) on"), /routes/);
    assert.equal((await routes("a")).enabled,true);
    assert.match(await submit(app.root,"a","$broker-subagent:broker status"), /routes/);
    assert.match(await submit(app.root,"a","unrelated message",{turn_id:"next"}), /opt-in exists/);
    assert.equal((await routes("a","high","next")).enabled,true);
    assert.equal((await routes("b")).enabled,false);
    assert.match(await submit(app.root,"a","/broker/off"), /Broker is off/);
    assert.match(await submit(app.root,"a","/broker/off"), /Broker is off/);
  } finally { await app.close(); }
});

test("routes distinguishes stale or missing hook confirmations from a verified off turn",async()=>{
  const app=await launchServer({enabled:[]});
  try {
    const status=async (turn,effort="high")=>(await app.client.request("tools/call",{
      name:"routes",arguments:{},_meta:envelope("chat",effort,turn),
    })).structuredContent;
    assert.equal((await status("missing")).blockedBy,"hook_unconfirmed");
    await submit(app.root,"chat","broker on",{turn_id:"first"});
    assert.equal((await status("first")).enabled,true);
    assert.equal((await status("next","ultra")).blockedBy,"ultra");
    const stale=await status("next");
    assert.equal(stale.enabled,false);
    assert.equal(stale.blockedBy,"hook_unconfirmed");
    assert.match(stale.recovery,/Do not poll/);
    assert.ok(JSON.stringify(stale).slice(0,130).includes("hook_unconfirmed"));
    await submit(app.root,"chat","broker off",{turn_id:"next"});
    assert.equal((await status("next")).blockedBy,null);
    assert.equal((await status("next")).enabled,false);
    assert.equal((await status("later")).blockedBy,"hook_unconfirmed");
  } finally { await app.close(); }
});

test("Ultra and unknown host effort block activation even if task metadata requests max", async () => {
  const app=await launchServer({enabled:[],onElicitation:approve});
  const call=async (name,effort,turn="test-turn") => (await app.client.request("tools/call",{
    name,arguments:name==="routes"?{}:{cwd:app.workspace,task:"test",reasoningEffort:"max",agentId:"unused",message:"x",_meta:envelope("id")},
    _meta:envelope("id",effort,turn),
  })).structuredContent;
  try {
    await submit(app.root,"id","/broker/on");
    assert.equal((await call("routes","ultra")).blockedBy,"ultra");
    assert.equal((await call("spawn_agent","ULTRA")).code,"broker_ultra");
    assert.equal((await call("send","ultra")).code,"broker_ultra");
    assert.equal((await call("release_dependency","ultra")).code,"broker_ultra");
    assert.equal((await call("routes","max")).enabled,false);
    await submit(app.root,"id","other",{turn_id:"next"});
    assert.equal((await call("routes","max","next")).enabled,false);
    await submit(app.root,"id","/broker/on");
    assert.equal((await call("routes",null)).blockedBy,"unknown_effort");
    assert.equal((await call("spawn_agent",null)).code,"broker_disabled");
    assert.equal(app.client.elicitationRequests.length,0);
    await assert.rejects(access(app.dataDir),{code:"ENOENT"});
  } finally {await app.close();}
});

test("Ultra stays quiet on ordinary and steered input but can finish previous work", () => crew(2, async ({spawn,app,rpc})=>{
  const {DatabaseSync}=await import("node:sqlite");
  const dir=path.join(app.root,".codex");
  await mkdir(dir,{recursive:true});
  const db=new DatabaseSync(path.join(dir,"state_5.sqlite"));
  try {
    db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, reasoning_effort TEXT); INSERT INTO threads VALUES('one','ultra'),('two','high')");
    assert.equal((await rpc("routes",{},"two")).enabled,true);
    const {agents:[running,report]}=await spawn({tasks:[{task:"slow"},{task:"x".repeat(600)+"TAIL"}]});
    const submitUltra=prompt=>submit(app.root,"one",prompt,{turn_id:"ultra-turn"});
    const call=async(name,args={})=>(await app.client.request("tools/call",{
      name,arguments:args,_meta:envelope("one","ultra","ultra-turn"),
    })).structuredContent;
    assert.equal(await submitUltra("ordinary"),"");
    assert.equal(await submitUltra("also check this"),"");
    assert.match(await submit(app.root,"two","other chat",{turn_id:"other"}),/opt-in exists/);
    assert.ok((await call("list_agents")).agents.some(a=>a.agentId===running.agentId));
    const result=await call("wait_agent",{agentIds:[report.agentId]});
    assert.match((await call("read_report",{reportId:result.agents[0].reportId})).text,/TAIL/);
    assert.equal((await call("send",{agentId:running.agentId,urgent:true,message:"no"})).code,"broker_ultra");
    assert.equal((await call("interrupt_agent",{agentId:running.agentId})).agent.status,"interrupted");
    assert.match(await submitUltra("$broker status"),/routes/);
    assert.equal((await call("routes")).blockedBy,"ultra");
    assert.match(await submitUltra("$broker-off"),/take over/);
    assert.equal(await submitUltra("continue solo"),"");
  } finally { db.close(); }
}));

test("switching to Ultra suspends existing opt-in and prevents queued launches", () => crew(1, async ({spawn,wait,app})=>{
  const {agents}=await spawn({tasks:[{task:"delayed first"},{task:"never"}]});
  const route=async (effort,turn) => (await app.client.request("tools/call", {
    name:"routes",arguments:{},_meta:envelope("one",effort,turn),
  })).structuredContent;
  await submit(app.root,"one","next",{turn_id:"ultra-turn"});
  const lock=await route("ultra","ultra-turn");
  assert.equal(lock.enabled,false);
  assert.equal(lock.blockedBy,"ultra");
  const result=await wait(agents);
  assert.deepEqual(result.agents.map(x=>x.status),["completed","interrupted"]);
  await submit(app.root,"one","next",{turn_id:"high-turn"});
  assert.equal((await route("high","high-turn")).enabled,true);
  await submit(app.root,"one","/broker/off");
  assert.equal((await route("high","high-turn")).enabled,false);
}));

test("desktop control mentions, shortcuts and standalone messages share one switch", async () => {
  const app = await launchServer({ enabled: [] });
  try {
    const control = async (prompt, effort = "max") => {
      const turn = "turn-" + ++sequence;
      const context = await submit(app.root, "desktop", prompt, { turn_id: turn });
      const { structuredContent: mode } = await app.client.request("tools/call", {
        name: "routes", arguments: {}, _meta: envelope("desktop", effort, turn),
      });
      return { context, mode };
    };
    let sequence = 0;
    const link = name => `[$${name}](/home/user/.agents/skills/${name}/SKILL.md)`;
    for (const input of ["$broker-subagent:broker-on", "[$broker-subagent:broker-on](/plugins/broker-subagent/skills/broker-on/SKILL.md)", "/broker on", "/broker-on", "$broker on", "$broker-on", "@broker on",
      link("broker") + "\u00a0on", link("broker-on"), "[$broker-subagent:broker](/skills/broker/SKILL.md) on"]) {
      assert.equal((await control(input)).mode.enabled, true, input);
      assert.equal((await control(link("broker-off"))).mode.enabled, false);
    }
    for (const input of ["$broker", "/broker", link("broker"), link("broker-status"), "/broker-status", "$broker status"]) {
      const { context, mode } = await control(input);
      assert.match(context, /requested Broker status/);
      assert.equal(mode.enabled, false);
    }
    for (const input of ["\"/broker-on\"", "Explain /broker-on", "on", "off", "`/broker on`",
      link("broker-on") + " off", "[$broker-on](/skills/broker-off/SKILL.md)", link("broker") + "\non"]) {
      assert.equal((await control(input)).mode.enabled, false, input);
    }
    assert.equal((await control(link("broker-on"), "ultra")).mode.blockedBy, "ultra");
    assert.equal((await control("$broker-status")).mode.enabled, false);
    assert.equal((await control(link("broker") + " on")).mode.enabled, true);
    assert.equal((await control("/broker status")).mode.enabled, true);
    assert.equal((await control("/broker-off")).mode.enabled, false);
  } finally { await app.close(); }
});

test("idle switches only confirm state, while direct controls carry work guidance", async () => {
  const root=await mkdtemp(path.join(tmpdir(),"broker-switch-"));
  try {
    for (const [index, command] of ["broker on","$broker-off","/broker on","关闭子代理"].entries()) {
      const cue=await submit(root,"chat",command,{turn_id:"turn-"+index});
      assert.match(cue,/verify it.*routes/);
      assert.doesNotMatch(cue,/replan|take over|dispatch useful/);
    }
    await submit(root,"chat","SENSITIVE_TASK",{turn_id:"work"});
    const steer=prompt=>submit(root,"chat",prompt,{turn_id:"work"});
    assert.match(await steer("broker on"),/replan.*dispatch/);
    assert.match(await steer("[$broker-off](/plugins/skills/broker-off/SKILL.md)"),/zero running and queued.*take over and continue/);
    assert.match(await steer("$broker on SENSITIVE_TASK"),/replan.*dispatch/);
    assert.match(await steer("broker off 请继续"),/take over and continue/);
    assert.doesNotMatch(await steer("broker status"),/replan|take over/);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test("controller messages wait for success, preserve order, ownership and dependencies", () => crew(2, async ({rpc, spawn, wait}) => {
  const {agents} = await spawn({tasks:[
    {name:"first", task:"delayed implementation", owns:["api"]},
    {name:"next", task:"verify", dependsOn:["first"]},
  ]});
  const agentId = agents[0].agentId;
  const [one, two] = await Promise.all(["update one", "update two"].map(message=>rpc("send", {agentId,message})));
  assert.equal(one.delivery, "queued");
  assert.equal(two.pendingMessages, 2);
  const waiting = await rpc("list_agents",{});
  assert.equal(waiting.agents[1].stage,"waiting_for_dependencies");
  assert.deepEqual(waiting.agents[1].waitingFor,["first"]);
  assert.equal(waiting.agents[0].pendingMessages,2);
  assert.equal(waiting.agents[1].status,"queued");
  const final = await wait(agents);
  assert.equal(final.agents[0].agentId,agentId);
  assert.match(final.agents[0].previousOutput,/delayed implementation/);
  assert.match(final.agents[0].output,/result:update one\s+update two/);
  assert.match(final.agents[1].output,/update one/);
  assert.equal(final.agents[0].pendingMessages,undefined);
}));

test("only explicit urgency steers, cancellation drops queued input", () => crew(2, async ({rpc,spawn,wait}) => {
  const {agents}=await spawn({tasks:[{task:"slow first"},{task:"slow second"}]});
  const agentId=agents[0].agentId;
  await assert.rejects(rpc("send",{agentId,message:"bad",urgent:"true"}),/invalid_input/);
  await rpc("send",{agentId,message:"stop now",urgent:true});
  await rpc("send",{agentId:agents[1].agentId,message:"never dispatch"});
  await rpc("interrupt_agent",{agentId:agents[1].agentId});
  const final=await wait(agents);
  assert.equal(final.agents[0].output,"steered:stop now");
  assert.equal(final.agents[1].status,"interrupted");
  assert.equal(final.agents[1].pendingMessages,undefined);
}));

test("off or a changed permission cancels only the queued follow-up", () => crew(2, async ({rpc,spawn,wait,app}) => {
  const a=await spawn({task:"delayed finish"});
  await rpc("send",{agentId:a.agentId,message:"do not run"});
  await rpc("routes",{},"one","read-only");
  const b=await spawn({task:"delayed finish"});
  await rpc("send",{agentId:b.agentId,message:"do not run"});
  await submit(app.root,"one","/broker off",{turn_id:"fresh-turn"});
  await writeFile(path.join(app.workspace,"allow-finish"),"");
  const final=await wait([a,b]);
  assert.ok(final.agents.every(x=>x.status==="completed" && x.output.startsWith("result:delayed finish") && !x.pendingMessages),JSON.stringify(final));
}));

test("explicit inline controls use the same live check, preserve the task and never publish it", async () => {
  const app = await launchServer({ enabled: [] });
  try {
    let seq=0;
    const run = async (text, effort="max") => {
      const turn="control-"+ ++seq;
      const context=await submit(app.root,"chat",text,{turn_id:turn});
      assert.doesNotMatch(context,/SENSITIVE_TASK|\p{Script=Han}|in Chinese/u);
      const {structuredContent:mode}=await app.client.request("tools/call",{name:"routes",arguments:{},_meta:envelope("chat",effort,turn)});
      return {context,mode};
    };
    const link="[$broker-on](/home/user/.agents/skills/broker-on/SKILL.md)";
    for (const input of [link+" SENSITIVE_TASK", "检查项目，"+link+"然后运行测试", "SENSITIVE_TASK\n$broker-on",
      "$ broker-on 写代码", "/broker on SENSITIVE_TASK", "做完检查 $broker on 再汇报", "/broker-on please",
      "[$broker](/x/broker/SKILL.md) on\n"+ "x".repeat(9000)]) {
      const on=await run(input);
      assert.equal(on.mode.enabled,true,input);
      assert.match(on.context,/enable Broker for this chat and verify it.*routes.*Continue/);
      assert.equal((await run("$broker status")).mode.enabled,true);
      const off=await run("SENSITIVE_TASK [$broker-off](/x/broker-off/SKILL.md)");
      assert.match(off.context,/disable Broker for this chat and verify it.*routes.*enabled=false.*Continue/);
      assert.equal(off.mode.enabled,false);
    }
    for (const input of ["broker","$broker","$broker-status","/broker status"]) {
      const status=await run(input);
      assert.match(status.context,/check whether Broker is enabled for this chat.*requested Broker status/);
      assert.equal(status.mode.enabled,false);
    }
    for (const quoted of ["`$broker-on` example","> $broker-on","说明 ```\n$broker-on\n```", "x$broker-on", "$broker-oncall", "$broker-on $broker-off"]) {
      assert.equal((await run(quoted)).mode.enabled,false,quoted);
    }
    const blocked=await run(link+" SENSITIVE_TASK","ultra");
    assert.equal(blocked.mode.blockedBy,"ultra");
    assert.match(blocked.context,/continue without Broker/);
    assert.equal((await run("ordinary")).mode.enabled,false);
    assert.equal((await run(link)).mode.enabled,true);
    const off=await run("$broker-off");
    assert.match(off.context,/disable Broker for this chat/);
    assert.match(off.context,/routes.*enabled=false/);
    assert.equal(off.mode.enabled,false);
  } finally { await app.close(); }
});

test("live host controls sibling access, even after a full-access call or a symlink", async () => {
  const app=await launchServer({onElicitation:approve, workspaceRoots:({root})=>[root]});
  try {
    const other=path.join(app.root,"api-gateway"), link=path.join(app.workspace,"other");
    await mkdir(other);
    await linkDirectory(other, link);
    const dispatch=(cwd,meta)=>app.client.request("tools/call",{
      name:"spawn_agent",_meta:meta,arguments:{cwd,task:"report cwd",access:"workspace-write"},
    });
    const meta=workspaceMeta(app.workspace,"main","workspace-write");
    const rules=meta["codex/sandbox-state"].permissionProfile.file_system.entries;
    const run=async (cwd,meta,mode)=>{
      const result=await dispatch(cwd,meta);
      assert.equal(result.structuredContent.sandbox,mode,JSON.stringify(result));
      const wait=await app.client.request("tools/call",{name:"wait_agent",_meta:meta,
        arguments:{agentIds:[result.structuredContent.agentId],timeoutMs:2500}});
      assert.equal(wait.structuredContent.agents[0].output,"cwd:"+await realpath(other));
    };
    await run(other,workspaceMeta(app.workspace,"main","danger-full-access"),"workspace-write");
    assert.equal((await dispatch(other,meta)).structuredContent.code,"workspace_denied");
    rules.push({access:"read",path:{type:"special",value:{kind:"root"}}});
    await run(link,meta,"read-only");
    rules.push({access:"write",path:{type:"path",path:other}});
    await run(other,meta,"workspace-write");
    rules.pop();
    await run(other,meta,"read-only");
    assert.equal(app.client.elicitationRequests.length,0);
  } finally { await app.close(); }
});

test("losing parent status holds new work, preserves the running worker and permits same-turn recovery", async()=>{
  const {DatabaseSync}=await import("node:sqlite");
  const thread=randomUUID(), turn=randomUUID();
  const app=await launchServer({enabled:[],statusDb:true,maxConcurrentAgents:3});
  const db=new DatabaseSync(path.join(app.root,"thread_history_1.sqlite"));
  const cwd=app.workspace;
  const meta=workspaceMeta(cwd,thread,"workspace-write");
  meta["x-codex-turn-metadata"].turn_id=turn;
  const rpc=async (name,args={}) => (await app.client.request("tools/call",{name,arguments:args,_meta:meta})).structuredContent;
  try {
    db.exec("CREATE TABLE thread_turns (thread_id TEXT,turn_id TEXT,status TEXT,PRIMARY KEY(thread_id,turn_id))");
    const set=db.prepare("INSERT OR REPLACE INTO thread_turns VALUES(?,?,?)");
    set.run(thread,turn,"inProgress");
    await submit(app.root,thread,"$broker-on",{turn_id:turn});
    const active=await rpc("spawn_agent",{cwd,task:"slow",name:"active"});
    assert.equal(active.status,"running");
    db.exec("DELETE FROM thread_turns");
    const paused=await rpc("spawn_agent",{cwd,task:"after recovery",name:"pending"});
    assert.equal(paused.stage,"waiting_for_controller");
    const sent=await rpc("send",{agentId:active.agentId,message:"must not steer",urgent:true});
    assert.equal(sent.code,"controller_unavailable");
    assert.equal((await rpc("list_agents")).agents.find(a=>a.name==="active").status,"running");
    set.run(thread,turn,"inProgress");
    const fresh=await rpc("spawn_agent",{cwd,task:"new assignment",name:"fresh"});
    assert.ok(["running","starting","completed"].includes(fresh.status));
    const result=await rpc("wait_agent",{waitForAll:true,agentIds:[paused.agentId,fresh.agentId]});
    assert.deepEqual(result.agents.map(a=>a.status),["completed","completed"]);
    assert.equal((await rpc("list_agents")).agents.find(a=>a.name==="active").status,"running");
    await rpc("interrupt_agent",{agentId:active.agentId});
  } finally { db.close(); await app.close(); }
});

test("parent failure fences queue promotion, pending sends and stale calls without stopping a sibling chat", async()=>{
  const {DatabaseSync}=await import("node:sqlite");
  const thread=randomUUID(), other=randomUUID(), turn=randomUUID();
  const app=await launchServer({enabled:[],maxConcurrentAgents:2,statusDb:true});
  const db=new DatabaseSync(path.join(app.root,"thread_history_1.sqlite"));
  const rpc=async (id,tool,args={},which=turn)=>{
    const meta=workspaceMeta(app.workspace,id,"workspace-write");
    meta["x-codex-turn-metadata"].turn_id=which;
    const result=await app.client.request("tools/call",{name:tool,arguments:args,_meta:meta});
    if (result.isError) throw new Error(result.structuredContent.code);
    return result.structuredContent;
  };
  try {
    db.exec("CREATE TABLE thread_turns (thread_id TEXT,turn_id TEXT,status TEXT,PRIMARY KEY(thread_id,turn_id))");
    const start=async(id,which)=>{
      db.prepare("INSERT INTO thread_turns VALUES(?,?,'inProgress')").run(id,which);
      await submit(app.root,id,"$broker-on",{turn_id:which});
    };
    await start(thread,turn);
    await start(other,turn);
    const cwd=app.workspace;
    const sibling=await rpc(other,"spawn_agent",{cwd,task:"slow independent"});
    const {agents}=await rpc(thread,"spawn_agent",{cwd,tasks:[
      {task:"delayed finish",name:"running"},{task:"must not run",name:"waiting"},
    ]});
    assert.equal(agents[1].status,"queued");
    const sent=await rpc(thread,"send",{agentId:agents[0].agentId,message:"never replay"});
    assert.equal(sent.delivery,"queued");
    db.prepare("UPDATE thread_turns SET status='failed' WHERE thread_id=?").run(thread);
    // Release the slot immediately, before the periodic monitor normally ticks.
    await writeFile(path.join(cwd,"allow-finish"),"");
    const result=await rpc(thread,"wait_agent",{waitForAll:true,agentIds:agents.map(a=>a.agentId)});
    assert.equal(result.agents[1].status,"interrupted");
    assert.ok(["completed","interrupted"].includes(result.agents[0].status));
    assert.equal(result.agents[0].pendingMessages,undefined);
    assert.doesNotMatch(result.agents[0].output??"",/never replay/);
    await assert.rejects(rpc(thread,"spawn_agent",{cwd,task:"stale"}),/broker_disabled/);
    assert.equal((await rpc(other,"list_agents")).agents[0].status,"running");
    await rpc(other,"interrupt_agent",{agentId:sibling.agentId});
    const next=randomUUID();
    await start(thread,next);
    const resumed=await rpc(thread,"send",{agentId:agents[0].agentId,message:"explicit next"},next);
    assert.equal(resumed.agentId,agents[0].agentId);
    const done=await rpc(thread,"wait_agent",{agentIds:[resumed.agentId]},next);
    assert.equal(done.agents[0].output,"result:explicit next");
  } finally { db.close(); await app.close(); }
});

test("a controller stop cancels silent, queued and follow-up work in only its chat, without polling", () =>
  crew(3, async ({rpc,spawn,wait,app}) => {
    const other=await spawn({task:"slow independent"},"two");
    const {agents}=await spawn({tasks:[{name:"api",task:"slow"},{name:"tools",task:"slow"},{name:"qa",task:"must never start",dependsOn:["api"]}]});
    assert.equal(agents[2].status,"queued");
    await rpc("send",{agentId:agents[0].agentId,message:"must not be replayed"});
    await stop(app.root,"one",{agent_id:"child"});
    await stop(app.root,"one",{turn_id:"older"});
    await new Promise(r=>setTimeout(r,360));
    assert.equal((await rpc("list_agents",{})).agents[0].status,"running");
    await stop(app.root,"one");
    await new Promise(r=>setTimeout(r,650));
    const ended=await wait(agents);
    assert.deepEqual(ended.agents.map(a=>a.status),["interrupted","interrupted","interrupted"]);
    assert.equal(ended.agents[0].pendingMessages,undefined);
    assert.equal((await rpc("list_agents",{},"two")).agents[0].status,"running");
    await assert.rejects(spawn({task:"no stale starts"}),/broker_disabled/);
    await rpc("interrupt_agent",{agentId:other.agentId},"two");
    await submit(app.root,"one","continue",{turn_id:"next"});
    const meta=workspaceMeta(app.workspace,"one","workspace-write");
    meta["x-codex-turn-metadata"].turn_id="next";
    const call=async(name,args={})=>(await app.client.request("tools/call",{name,arguments:args,_meta:meta})).structuredContent;
    assert.equal((await call("routes")).enabled,true);
    assert.ok((await call("list_agents")).agents.every(a=>a.status==="interrupted"));
    const agentId=agents[0].agentId;
    await call("send",{agentId,message:"explicit continuation"});
    const resumed=await call("wait_agent",{agentIds:[agentId],timeoutMs:2000});
    assert.equal(resumed.agents[0].output,"result:explicit continuation");
  }));

test("main interruption drains pending approvals without granting them", () => crew(1, async ({rpc,spawn,app})=>{
  const job=await spawn({task:"approval"});
  await new Promise(r=>setTimeout(r,150));
  const live=(await rpc("list_agents",{})).agents[0];
  assert.equal(live.needsInteraction,true);
  assert.equal(live.stage,"waiting_for_command_approval");
  await stop(app.root,"one");
  await new Promise(r=>setTimeout(r,500));
  assert.equal((await rpc("list_agents",{})).agents[0].status,"interrupted");
  assert.equal(app.client.elicitationRequests.length,0);
  assert.ok(job.agentId);
}));

test("twelve concurrent workers, one team delta, live and scoped history, no thirteenth assignment",()=>crew(undefined,async({app,rpc,spawn,wait})=>{
  const tasks=Array.from({length:12},(_,i)=>({task:"delayed work"+i,name:"worker"+i}));
  const schema=(await app.client.request("tools/list")).tools;
  const properties=name=>schema.find(t=>t.name===name).inputSchema.properties;
  assert.equal(properties("spawn_agent").tasks.maxItems,12);
  assert.equal(properties("spawn_agent").dependsOn.maxItems,11);
  assert.equal(properties("wait_agent").agentIds.maxItems,12);
  assert.equal(properties("release_dependency").targets.maxItems,12);
  assert.equal((await rpc("routes",{})).maxConcurrentAgents,12);
  await assert.rejects(spawn({tasks:[...tasks,{task:"extra"}]}),/invalid_input/);
  const batch=await spawn({scope:"limit",tasks});
  assert.equal(batch.agents.length,12);
  assert.equal(batch.team.running,12);
  assert.ok(batch.agents.every(a=>a.status==="running"));
  assert.equal((await rpc("routes",{})).team,undefined);
  const done=await wait(batch.agents);
  assert.equal(done.agents.length,12);
  assert.ok(done.agents.every(a=>a.status==="completed"));
  assert.equal(done.team.running,0);
  const seen=new Set();
  let part=done;
  for (let i=0;i<12;i++) {
    for (const m of part.updates??[]) seen.add(m.agentId);
    if (!part.moreUpdates) break;
    part=await rpc("wait_agent",{});
  }
  assert.equal(seen.size,12);
  assert.equal((await rpc("list_agents",{})).agents.length,0);
  assert.equal((await rpc("list_agents",{history:true,scope:"limit"})).agents.length,12);
  assert.equal((await rpc("list_agents",{history:true,scope:"other"})).agents.length,0);
  await assert.rejects(wait([...batch.agents,batch.agents[0]]),/invalid_input/);
}));

test("snapshot does not deliver messages and a targeted wait still retrieves the full result",()=>crew(1,async({rpc,spawn})=>{
  const a=await spawn({task:"delayed first",name:"worker"});
  await new Promise(r=>setTimeout(r,920));
  for(const _ of [1,2]){
    const snap=await rpc("list_agents",{});
    assert.ok(snap.unreadUpdates);
    assert.equal(snap.updates,undefined);
    assert.equal(snap.agents[0].unreadResult,true);
    assert.equal(snap.agents[0].resultKey,undefined);
  }
  const result=await rpc("wait_agent",{});
  assert.match(result.updates[0].message,/first/);
  assert.equal(result.agents[0].output,undefined);
  assert.equal((await rpc("list_agents",{})).agents.length,0);
  assert.match((await rpc("wait_agent",{agentIds:[a.agentId]})).agents[0].output,/first/);
}));

test("negotiated wait tasks return progress only to the client and never consume cancelled mail",async()=>{
  const app=await launchServer({modern:true,enabled:["one"]});
  const key="io.modelcontextprotocol/tasks";
  try {
    assert.deepEqual(app.initialized.capabilities.extensions[key],{});
    const meta=workspaceMeta(app.workspace,"one","workspace-write");
    const call=(name,args,extra={})=>app.client.request("tools/call",{name,arguments:args,_meta:{...meta,...extra}});
    const caps={"io.modelcontextprotocol/clientCapabilities":{extensions:{[key]:{}}}};
    assert.equal((await call("wait_agent",{})).resultType,"complete");
    const worker=await call("spawn_agent",{cwd:app.workspace,task:"delayed work",name:"testing"});
    assert.ok(worker.structuredContent.agentId);
    const task=await call("wait_agent",{},caps);
    assert.equal(task.resultType,"task");
    assert.equal(task.status,"working");
    assert.match(task.statusMessage,/1 running/);
    await assert.rejects(app.client.request("tasks/get",{taskId:task.taskId,_meta:{threadId:"other"}}));
    await app.client.request("tasks/cancel",{taskId:task.taskId});
    await assert.rejects(app.client.request("tasks/get",{taskId:task.taskId}));
    const next=await call("wait_agent",{},caps);
    const get=()=>app.client.request("tasks/get",{taskId:next.taskId});
    let reply=await get();
    for(let i=0; i<40 && reply.status==="working";i++){
      await new Promise(r=>setTimeout(r,50));
      reply=await get();
    }
    assert.equal(reply.status,"completed");
    assert.match(reply.result.structuredContent.updates[0].message,/delayed work/);
    assert.deepEqual(await get(),reply);
    assert.equal((await call("wait_agent",{})).structuredContent.reason,"idle");
  } finally {await app.close();}
});

test("only the newest notice watcher stays active, plain worker text never arms one", async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"broker-lease-"));
  const children=[];
  function start(tool_response) {
    const child=spawnProcessForNotice(root);
    const chunks=[];
    child.stdout.on("data",x=>chunks.push(x));
    const exit=new Promise(resolve=>child.once("exit",code=>resolve([code,chunks.join("")])));
    children.push(child);
    child.stdin.end(JSON.stringify({tool_name:"mcp__broker__wait_agent",hook_event_name:"PostToolUse",session_id:"lease",tool_response}));
    return exit;
  }
  try {
    const text=start({content:[{text:"watchTeam"}]});
    const watches=Array.from({length:5},()=>start({structuredContent:{watchTeam:true}}));
    await new Promise(r=>setTimeout(r,1350));
    assert.equal(children.filter(c=>c.exitCode===null).length,1);
    assert.deepEqual(await text,[0,""]);
    const dir=path.join(root,".local/state/mixagents-broker/notices");
    const [lease]=await (await import("node:fs/promises")).readdir(dir);
    assert.match(lease,/^[a-f0-9]{64}\.watch$/);
    await writeFile(path.join(dir,lease.slice(0,-6)),"");
    const results=await Promise.all(watches);
    assert.equal(results.filter(([code,s])=>code===0 && s.includes("Broker has a team update")).length,1);
  } finally {
    for(const c of children) if(c.exitCode===null)c.kill();
    await rm(root,{recursive:true,force:true});
  }
});

test("older namespaced skill mentions and the new name control the same chat",async()=>{
  const home=await mkdtemp(path.join(tmpdir(),"broker-name-"));
  try {
    for(const name of ["codex-"+"broker-subagent","broker-subagent"]){
      assert.match(await submit(home,"one","$"+name+":broker on inspect this"),/Broker on with a task/);
      assert.match(await submit(home,"one","$"+name+":broker off"),/Broker off/);
    }
  } finally {await rm(home,{recursive:true,force:true});}
});

test("each added goal gets a fresh planning cue without changing the live grant or forcing a spawn",()=>crew(3,async({app,rpc,spawn,wait})=>{
  const control=await rpc("routes",{});
  assert.equal(control.enabled,true);
  const original=await spawn({name:"metrics",scope:"accuracy",task:"delayed metric",owns:["metric.py"]});
  const cue=await submit(app.root,"one","SENSITIVE_ADDED_GOAL");
  assert.match(cue,/New input during this turn/);
  assert.match(cue,/own scope and disjoint outputs/);
  assert.match(cue,/corrections.*cancellations/);
  assert.doesNotMatch(cue,/SENSITIVE_ADDED_GOAL/);
  assert.equal((await rpc("list_agents",{})).agents.length,1);
  const chart=await spawn({name:"chart",scope:"curve",task:"delayed chart",owns:["curve.png"]});
  assert.equal(chart.team.running,2);
  const conflict=await spawn({name:"other",scope:"export",task:"updated export",owns:["curve.png"]});
  assert.equal(conflict.stage,"waiting_for_files");
  const result=await wait([original,chart,conflict]);
  assert.deepEqual(result.agents.map(a=>a.status),["completed","completed","completed"]);
  assert.match(await submit(app.root,"one","$broker-on Additional goal"),/New input during this turn/);
  assert.match(await submit(app.root,"one","$broker on"),/replan.*dispatch/);
  assert.doesNotMatch(await submit(app.root,"one","$broker status"),/replan|take over/);
  assert.match(await submit(app.root,"one","$broker off"),/take over and continue/);
  assert.doesNotMatch(await submit(app.root,"one","other"),/dispatch it now|independent deliverables/);
  assert.equal((await rpc("routes",{})).enabled,false);
  assert.equal((await rpc("routes",{},"two")).enabled,true);
  const first=await submit(app.root,"two","new task",{turn_id:"other-turn"});
  assert.match(first,/every user message/);
  assert.doesNotMatch(first,/New input during this turn/);
}));
