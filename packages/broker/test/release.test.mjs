import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const repositoryRoot = path.resolve(packageRoot, "../..");

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

test("release metadata exposes two independently versioned Broker plugins with aligned versions", async () => {
  const pluginRoot = path.join(packageRoot, "plugin", "broker-subagent");
  const [packageManifest, pluginManifest, runtimeManifest, lockfile, marketplace, mcpConfig] =
    await Promise.all([
      readJson(path.join(packageRoot, "package.json")),
      readJson(path.join(pluginRoot, ".codex-plugin", "plugin.json")),
      readJson(path.join(pluginRoot, "package.json")),
      readJson(path.join(packageRoot, "package-lock.json")),
      readJson(path.join(repositoryRoot, ".agents", "plugins", "marketplace.json")),
      readJson(path.join(pluginRoot, ".mcp.json")),
    ]);

  assert.match(packageManifest.version, /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
  assert.equal(runtimeManifest.version, packageManifest.version);
  assert.equal(pluginManifest.version, `${runtimeManifest.name}-${runtimeManifest.version}`);
  assert.equal(lockfile.name, packageManifest.name);
  assert.equal(lockfile.packages[""].name, packageManifest.name);
  assert.equal(lockfile.version, packageManifest.version);
  assert.equal(lockfile.packages[""].version, packageManifest.version);
  assert.equal(packageManifest.private, true);
  assert.equal(pluginManifest.name, "broker-subagent");
  assert.doesNotMatch(JSON.stringify(pluginManifest.interface), /\p{Script=Han}/u);
  assert.deepEqual(pluginManifest.interface.defaultPrompt, ["$broker-on","$broker status","$broker-off"]);
  assert.equal(runtimeManifest.name, pluginManifest.name);
  assert.equal(runtimeManifest.private, true);
  assert.equal(path.basename(pluginRoot), pluginManifest.name);

  assert.equal(marketplace.name, "broker-subagent");
  assert.deepEqual(marketplace.plugins.map(p => p.name), ["broker-subagent", "broker-hooks"]);
  const hooksRoot = path.resolve(repositoryRoot, marketplace.plugins[1].source.path);
  assert.equal(hooksRoot, path.join(packageRoot,"plugin","broker-hooks"));
  const hooks = await readJson(path.join(hooksRoot,".codex-plugin/plugin.json"));
  const hookPkg = await readJson(path.join(hooksRoot,"package.json"));
  assert.equal(hooks.name, "broker-hooks");
  assert.equal(hooks.version, `broker-hooks-${hookPkg.version}`);
  assert.equal(hooks.mcpServers, undefined);
  assert.equal(hooks.hooks, "./hooks/hooks.json");
  assert.equal(pluginManifest.hooks, undefined);
  await assert.rejects(access(path.join(pluginRoot,"hooks")), {code:"ENOENT"});
  await assert.rejects(access(path.join(pluginRoot,"dist","switch.js")), {code:"ENOENT"});
  await assert.rejects(access(path.join(hooksRoot,"dist","server.js")), {code:"ENOENT"});
  const entry = marketplace.plugins[0];
  assert.equal(entry.name, pluginManifest.name);
  assert.equal(entry.source.source, "local");
  assert.equal(path.resolve(repositoryRoot, entry.source.path), pluginRoot);
  assert.equal(entry.policy.installation, "AVAILABLE");
  assert.equal(entry.policy.authentication, "ON_INSTALL");
  assert.equal(entry.category, pluginManifest.interface.category);
  assert.ok(
    mcpConfig.mcpServers.broker.env_vars.includes("CODEX_MANAGED_PACKAGE_ROOT"),
  );

  await access(path.join(pluginRoot, ".codex-plugin", "plugin.json"));
  await access(path.join(pluginRoot, ".mcp.json"));
  await access(path.join(pluginRoot, "README.md"));
  await access(path.join(pluginRoot, "skills", "broker", "SKILL.md"));
  await access(path.join(pluginRoot, "dist", "codex-process.js"));
  await access(path.join(pluginRoot, "dist", "server.js"));
  await access(path.join(pluginRoot, "dist", "progress.js"));
  assert.ok(runtimeManifest.files.includes("third-party"));
  const notices = path.join(pluginRoot, "third-party", "codex");
  assert.match(await readFile(path.join(notices, "LICENSE"), "utf8"), /Apache License/);
  assert.match(await readFile(path.join(notices, "NOTICE"), "utf8"), /github.com\/openai\/codex\/tree\/[a-f0-9]{40}/);
});

test("all quickstarts and shipped examples opt in to role-based access explicitly", async () => {
  const { parseConfig } = await import("../plugin/broker-subagent/dist/config.js");
  for (const rel of ["README.md", "README.en.md", "packages/broker/README.md", "packages/broker/README.zh-CN.md",
    "packages/broker/examples/broker.example.json", "packages/broker/examples/broker.subagent.json"]) {
    const file = path.join(repositoryRoot, rel);
    const text = await readFile(file, "utf8");
    const json = rel.endsWith(".json") ? text : text.match(/```json\s+([\s\S]*?)\s*```/u)?.[1];
    assert.ok(json, rel);
    const config = parseConfig(JSON.parse(json), file);
    assert.equal(config.routes.find(r => r.id === config.defaultRoute)?.maxAccess, "inherit", rel);
  }
});

test("the reported release name matches the npm artifact stem", async () => {
  const {BROKER_RELEASE} = await import("../plugin/broker-subagent/dist/version.js");
  const release = await readJson(
    path.join(packageRoot, "plugin", "broker-subagent", "package.json"),
  );
  assert.equal(BROKER_RELEASE, `${release.name}-${release.version}`);
});

test("all ten icon designs render and every installed entry uses the chosen design", async () => {
  const plugin = path.join(packageRoot, "plugin/broker-subagent");
  const dir = path.join(packageRoot, "icons");
  const active = (await readFile(path.join(dir,"active.txt"),"utf8")).trim();
  const manifest = await readJson(path.join(plugin, ".codex-plugin/plugin.json"));
  const pkg = await readJson(path.join(plugin,"package.json"));
  assert.ok(pkg.files.includes("assets"));
  const icons = new Map();
  for (let i = 1; i <= 10; i++) {
    const id = String(i).padStart(2,"0");
    const svg = await readFile(path.join(dir,id+".svg"));
    const small = new Resvg(svg,{fitTo:{mode:"width",value:16}}).render();
    const alpha = small.pixels.filter((_,index) => index % 4 === 3);
    assert.equal(alpha.length, 256);
    assert.equal(alpha[0], 0);
    assert.ok(alpha.filter(a => a >= 128).length >= 40, id);
    icons.set(id, svg);
  }
  assert.ok(icons.has(active));
  for (const [key,field,size] of [["composerIcon","icon_small",64], ["logo","icon_large",256]]) {
    const file = manifest.interface[key];
    assert.match(file, /^\.\/assets\/\w+\.png$/);
    const png = new Resvg(icons.get(active),{fitTo:{mode:"width",value:size}}).render().asPng();
    assert.deepEqual(await readFile(path.join(plugin,file)), png);
    for (const folder of ["skills/broker","skills/broker-on",
                          "skills/broker-off","skills/broker-status"]) {
      const ui = await readFile(path.join(plugin,folder,"agents/openai.yaml"),"utf8");
      assert.ok(ui.includes(field + ': "' + file + '"'), folder);
      assert.deepEqual(await readFile(path.join(plugin,folder,file)), png);
    }
  }
});

test("only the three local hooks are bundled, with fixed Windows entry points", async () => {
  const plugin = path.join(packageRoot, "plugin", "broker-hooks");
  const cfg = await readJson(path.join(plugin, "hooks", "hooks.json"));
  const windows = file => "node -e \"import(require('node:url').pathToFileURL(require('node:path').join(process.env.PLUGIN_ROOT,'dist/" + file + ".js')))\"";
  assert.deepEqual(cfg.hooks, { UserPromptSubmit: [{hooks: [{
    type:"command",command:'node "$PLUGIN_ROOT/dist/switch.js"',commandWindows:windows("switch"),timeout:5,
  }]}], PostToolUse: [{
    matcher: "^mcp__broker__(spawn_agent|send|wait_agent)$",
    hooks: [{type:"command",command:'node "$PLUGIN_ROOT/dist/notify.js"',commandWindows:windows("notify"),async:true,timeout:120}],
  }], Interrupt: [{hooks: [{
    type:"command",command:'node "$PLUGIN_ROOT/dist/interrupt.js"',commandWindows:windows("interrupt"),timeout:3,
  }]}]});
  await access(path.join(plugin,"dist","interrupt.js"));
  assert.ok((await readJson(path.join(plugin,"package.json"))).files.includes("hooks"));
  await access(path.join(plugin,"dist","notify.js"));
  await access(path.join(plugin,"dist","switch.js"));
});

test("the packaged controller and standing policy keep delegation and critical review together", async () => {
  for (const file of ["plugin/broker-subagent/skills/broker/SKILL.md", "examples/codex-delegation.md"]) {
    const text = await readFile(path.join(packageRoot, file), "utf8");
    assert.match(text, /configured default route/);
    assert.match(text, /parallel/i);
    assert.match(text, /design decisions/i);
    assert.match(text, /mid-turn additions/i);
    assert.match(text, /personally.*critical diffs/i);
  }
});

test("desktop skills are explicit controls separate from the namespaced controller", async () => {
  const root = path.join(packageRoot, "plugin", "broker-subagent");
  assert.ok((await readJson(path.join(root, "package.json"))).files.includes("skills"));
  for (const name of ["broker-on", "broker-off", "broker-status"]) {
    const folder = path.join(root, "skills", name);
    const skill = await readFile(path.join(folder, "SKILL.md"), "utf8");
    const ui = await readFile(path.join(folder, "agents/openai.yaml"), "utf8");
    assert.doesNotMatch(skill + ui, /\p{Script=Han}|in Chinese/u);
    assert.ok(skill.startsWith(`---\nname: ${name}\n`));
    assert.ok(ui.includes(`display_name: "${name}"`));
    assert.match(ui, /allow_implicit_invocation: false/);
  }
});
