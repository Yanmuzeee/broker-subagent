// Real Codex App Server startup materialization from a temporary Git marketplace.
// No plugin/list, model call, hook execution or hook-trust write.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const codexBin = process.env.MIXAGENTS_BROKER_CODEX_BIN ?? "codex";
const hookConfig = JSON.parse(await readFile(new URL("../../plugin/broker-hooks/hooks/hooks.json",import.meta.url),"utf8"));
const expectedCommands = Object.values(hookConfig.hooks)
  .map(([group]) => group.hooks[0][process.platform === "win32" ? "commandWindows" : "command"]).sort();
const exec = promisify(execFile);
const coreId = "broker-subagent@broker-subagent", hooksId = "broker-hooks@broker-subagent";
const coreSkills = (entry) => entry.skills.filter((s) => s.pluginId === coreId);
const expectedSkills = ["broker-subagent:broker", "broker-subagent:broker-off", "broker-subagent:broker-on", "broker-subagent:broker-status"];
const waitMs = 12_000, rpcMs = 8_000;

async function appServer(home, codexHome, cwd, env) {
  const child = spawn(codexBin, ["app-server", "--stdio"], {
    cwd, stdio: ["pipe", "pipe", "ignore"], env: { ...env, HOME: home, USERPROFILE: home, CODEX_HOME: codexHome },
  });
  const pending = new Map(); let seq = 0, dead;
  const fail = (error) => { dead = error; for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error); } pending.clear(); };
  child.stdin.on("error", () => {}); child.once("error", fail);
  child.once("exit", (code, signal) => fail(new Error(`codex app-server exited (${code ?? signal})`)));
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    const p = pending.get(m.id); if (!p) return;
    pending.delete(m.id); clearTimeout(p.timer);
    m.error ? p.reject(new Error(`${p.method}: ${JSON.stringify(m.error)}`)) : p.resolve(m.result);
  });
  const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
  const rpc = (method, params) => new Promise((resolve, reject) => {
    if (dead) return reject(dead);
    const id = ++seq, timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, rpcMs);
    pending.set(id, { method, resolve, reject, timer }); send({ id, method, params });
  });
  await rpc("initialize", { clientInfo: { name: "broker_marketplace_test", version: "1" }, capabilities: { experimentalApi: true } });
  send({ method: "initialized" });
  return { rpc, async close() {
    if (!child.pid || child.exitCode !== null || child.signalCode) return;
    const exited = once(child, "exit"); child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 2_000);
    try { await exited; } finally { clearTimeout(timer); }
  } };
}

async function waitFor(server, cwd, ready) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const skills = (await server.rpc("skills/list", { cwds: [cwd], forceReload: true })).data[0];
    const hooks = (await server.rpc("hooks/list", { cwds: [cwd] })).data[0];
    if (ready(skills, hooks)) return { skills, hooks };
    if (Date.now() >= deadline) assert.fail(`materialization timed out: ${coreSkills(skills).length} core skills, ${hooks.hooks.length} hooks`);
    await delay(100);
  }
}

function checkSkills(entry, codexHome, version) {
  assert.deepEqual(entry.errors, []);
  const skills = coreSkills(entry);
  assert.deepEqual(skills.map((s) => s.name).sort(), expectedSkills);
  const root = path.join(codexHome, "plugins", "cache", "broker-subagent", "broker-subagent", version) + path.sep;
  for (const s of skills) { assert.equal(s.enabled, true); assert.ok(s.path.startsWith(root), s.path); }
  return skills;
}

function checkHooks(entry) {
  assert.deepEqual(entry.errors, []);
  assert.equal(entry.hooks.length, 3);
  assert.ok(entry.hooks.every((h) => h.pluginId === hooksId && h.source === "plugin"));
  assert.deepEqual(entry.hooks.map((h) => h.eventName).sort(), ["interrupt", "postToolUse", "userPromptSubmit"]);
  assert.deepEqual(entry.hooks.map((h) => h.command).sort(), expectedCommands);
  assert.equal(new Set(entry.hooks.map((h) => h.key)).size, 3);
  for (const h of entry.hooks) assert.ok(h.key && h.currentHash);
  return entry.hooks;
}

const hooksFingerprint = (hooks) => hooks.map(({ key, currentHash }) => ({ key, currentHash })).sort((a, b) => a.key.localeCompare(b.key));

test("Codex startup materializes the Git marketplace and keeps hook hashes stable", { timeout: 45_000 }, async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "broker-marketplace-")));
  const home = path.join(root, "home"), codexHome = path.join(root, "codex"), gitConfig = path.join(root, "gitconfig");
  const cwd = path.join(root, "workspace"), stable = path.join(root, "stable");
  const env = {
    PATH: process.env.PATH, LANG: "C.UTF-8", GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Broker Test", GIT_AUTHOR_EMAIL: "broker-test@example.invalid",
    GIT_COMMITTER_NAME: "Broker Test", GIT_COMMITTER_EMAIL: "broker-test@example.invalid",
    HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost",
  };
  const git = (...args) => exec("git", args, { cwd: stable, env: { ...env, HOME: home, USERPROFILE: home } });
  let server;
  try {
    for (const dir of [home, codexHome, cwd, stable]) await mkdir(dir, { recursive: true });
    await writeFile(gitConfig, "");
    for (const rel of [".agents/plugins/marketplace.json", "packages/broker/plugin/broker-subagent", "packages/broker/plugin/broker-hooks"]) {
      const target = path.join(stable, rel);
      await mkdir(path.dirname(target), { recursive: true });
      await cp(path.join(repoRoot, rel), target, { recursive: true });
    }
    await git("init", "--quiet", "--object-format=sha256", "-b", "stable"); await git("add", "-A"); await git("commit", "--quiet", "-m", "initial");
    await writeFile(path.join(codexHome, "config.toml"), [
      "[marketplaces.broker-subagent]", 'source_type = "git"', `source = ${JSON.stringify(pathToFileURL(stable).href)}`, 'ref = "stable"',
      "", `[plugins."${coreId}"]`, "enabled = true", "", `[plugins."${hooksId}"]`, "enabled = true", "",
    ].join("\n"));
    const manifestPath = path.join(stable, "packages/broker/plugin/broker-subagent/.codex-plugin/plugin.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const ready = (skills, hooks) => skills.errors.length === 0 && hooks.errors.length === 0 &&
      coreSkills(skills).length === 4 && hooks.hooks.length === 3;
    server = await appServer(home, codexHome, cwd, env);
    const first = await waitFor(server, cwd, ready);
    checkSkills(first.skills, codexHome, manifest.version);
    const before = hooksFingerprint(checkHooks(first.hooks));
    await server.close(); server = null;

    const nextVersion = manifest.version.replace(/(\d+)$/, (n) => String(Number(n) + 1));
    assert.notEqual(nextVersion, manifest.version);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, version: nextVersion }, null, 2) + "\n");
    const marker = `startup-bump-${nextVersion.replaceAll(".", "-")}`;
    const skillPath = path.join(stable, "packages/broker/plugin/broker-subagent/skills/broker/SKILL.md");
    const source = await readFile(skillPath, "utf8");
    const updated = source.replace(/^description: (.*)$/m, (_, text) => `description: ${text} ${marker}`);
    assert.notEqual(updated, source);
    await writeFile(skillPath, updated);
    await git("add", "-A"); await git("commit", "--quiet", "-m", "bump core");

    server = await appServer(home, codexHome, cwd, env);
    const second = await waitFor(server, cwd, (skills, hooks) => ready(skills, hooks) &&
      coreSkills(skills).every((s) => s.path.includes(nextVersion)) &&
      coreSkills(skills).some((s) => s.description.includes(marker)));
    const bumped = checkSkills(second.skills, codexHome, nextVersion);
    assert.ok(bumped.find((s) => s.name === "broker-subagent:broker").description.includes(marker));
    assert.deepEqual(hooksFingerprint(checkHooks(second.hooks)), before);
  } finally {
    await server?.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test("fresh Git install can immediately roll back to a pinned build and return to stable", {timeout:45000}, async()=>{
  const tmp=await realpath(await mkdtemp(path.join(tmpdir(),"broker-ref-")));
  const stable=path.join(tmp,"remote"), home=path.join(tmp,"user");
  try {
    await mkdir(stable);
    await mkdir(home);
    await mkdir(path.join(home,"codex"));
    const env={HOME:home, USERPROFILE:home, CODEX_HOME:path.join(home,"codex"), PATH:process.env.PATH,
      GIT_AUTHOR_NAME:"Test",GIT_COMMITTER_NAME:"Test",GIT_AUTHOR_EMAIL:"test@example.invalid",GIT_COMMITTER_EMAIL:"test@example.invalid",
      GIT_TERMINAL_PROMPT:"0",GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:"file",
      GIT_CONFIG_COUNT:"1",GIT_CONFIG_KEY_0:"url."+pathToFileURL(stable).href+".insteadOf",
      GIT_CONFIG_VALUE_0:"https://github.com/Yanmuzeee/broker-subagent.git",
      HTTP_PROXY:"http://127.0.0.1:9", HTTPS_PROXY:"http://127.0.0.1:9"};
    const git=(...args)=>exec("git",args,{cwd:stable,env});
    for (const rel of [".agents/plugins/marketplace.json","packages/broker/plugin"]) {
      await cp(path.join(repoRoot,rel),path.join(stable,rel),{recursive:true});
    }
    const plugin=path.join(stable,"packages/broker/plugin/broker-subagent/.codex-plugin/plugin.json");
    const before=JSON.parse(await readFile(plugin,"utf8"));
    await git("init","-q","--object-format=sha256","-b","stable");
    await git("add","-A");await git("commit","-qm","first");await git("tag","dist-v0.1.0");
    await writeFile(plugin,JSON.stringify({...before,version:"broker-subagent-1.0.0"}));
    await git("add","-A");await git("commit","-qm","current");
    const run=async(...args)=>(await exec(process.execPath,[path.join(repoRoot,"packages/broker/scripts/install.mjs"),...args],
      {cwd:home,env,timeout:15000})).stdout;
    assert.match(await run(),/broker-subagent-1\.0\.0/);
    assert.ok((await run("--migrate","--ref","dist-v0.1.0")).includes(before.version));
    assert.match(await run("--migrate"),/broker-subagent-1\.0\.0/);
  } finally {await rm(tmp,{recursive:true,force:true,maxRetries:3});}
});
