#!/usr/bin/env node
// Explicit host-local installer. All plugin configuration changes go through Codex.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";

// The release installer must run before any plugin files exist. Locate the
// native executable, never pass marketplace paths through a command shell.
export function resolveCodexExecutable(env = process.env, {platform = process.platform, arch = process.arch} = {}) {
  if (platform !== "win32") return "codex";
  const vars = Object.fromEntries(Object.entries(env).map(([key,value])=>[key.toUpperCase(),value]));
  const explicit = vars.MIXAGENTS_BROKER_CODEX_BIN;
  const file = p => statSync(p,{throwIfNoEntry:false})?.isFile();
  const cpu = { x64:"x86_64", arm64:"aarch64" }[arch];
  function managed(root) {
    if (!cpu || !root || !isAbsolute(root)) return;
    const target = "codex-win32-" + arch;
    for (const pkg of [join(root,"node_modules","@openai",target),join(dirname(root),target),root]) {
      for (const sub of ["bin","codex"]) {
        const exe = join(pkg,"vendor",cpu+"-pc-windows-msvc",sub,"codex.exe");
        if (file(exe)) return exe;
      }
    }
  }
  function besideShim(dir) {
    const modules = basename(dir).toLowerCase() === ".bin" ? dirname(dir) : join(dir,"node_modules");
    return managed(join(modules,"@openai","codex"));
  }
  if (explicit && explicit.toLowerCase() !== "codex") {
    if (isAbsolute(explicit) && file(explicit)) {
      if (/\.exe$/i.test(explicit)) return explicit;
      if (/^codex\.(cmd|ps1|bat)$/i.test(basename(explicit))) {
        const exe = besideShim(dirname(explicit));
        if (exe) return exe;
      }
    }
  } else {
    const npm = managed(vars.CODEX_MANAGED_PACKAGE_ROOT);
    if (npm) return npm;
    const dirs = (vars.PATH??"").split(";").map(p=>p.trim().replace(/^"|"$/g,"")).filter(isAbsolute);
    const direct = dirs.map(dir=>join(dir,"codex.exe")).find(file);
    if (direct) return direct;
    for (const dir of dirs) {
      if (!["codex.cmd","codex.ps1","codex.bat"].some(name=>file(join(dir,name)))) continue;
      const exe = besideShim(dir);
      if (exe) return exe;
    }
  }
  throw Error("Install Codex or set MIXAGENTS_BROKER_CODEX_BIN to the full path of codex.exe.");
}

let args, scratch, executable;
const name = "broker-subagent";
const ids = [name,"broker-hooks"].map(id => id+"@"+name);
const source = "https://github.com/Yanmuzeee/broker-subagent.git";

function codex(argv, home) {
  const env = {...process.env, GIT_TERMINAL_PROMPT:"0"};
  if (home) env.CODEX_HOME = home;
  try {
    return JSON.parse(execFileSync(executable, ["plugin",...argv,"--json"], {
      env, cwd:scratch, encoding:"utf8",timeout:120000,stdio:["ignore","pipe","pipe"],
    }));
  } catch (e) {
    const why = e.code === "ENOENT" ? "Install Codex and check PATH." :
      (e.stderr || e.message).trim().split("\n").at(-1);
    throw Error("codex plugin "+argv.slice(0,2).join(" ")+" failed. "+why);
  }
}

function check(result) {
  if (result.errors?.length) throw Error("Marketplace refresh failed. Run codex plugin marketplace upgrade broker-subagent for details.");
}

function install(target, home) {
  const result = codex(["marketplace","add",...target],home);
  if (result.marketplaceName !== name) throw Error("Unexpected marketplace name.");
  for (const id of ids) {
    const item = codex(["add",id],home);
    if (item.pluginId !== id) throw Error("Unexpected plugin identity.");
    if (!home) console.log(item.version);
  }
}

// Exact digests of the four unmodified standalone aliases shipped in 0.2.18–20.
// Modified copies and symlinks remain user-owned; never follow or overwrite them.
const legacy = {
  "broker":"21be0aec5f49ea29d3bdbd702a421e6905fa07316a2565636548e15b1d6b18f5",
  "broker-on":"81b41458de259311eecc4ebe3b856d957a7ad109711eca8d1206ee0d682ac4cd",
  "broker-off":"90bab65b3990392b049c4160be66d703c84cfe5f80b2a963fb3e60ad3b28c54d",
  "broker-status":"f7571bed4207fd9754ad15451fae27cb6aa0cc4260c5667a6a9e84ec1d014ffa",
};

function original(dir, expected) {
  const paths = [];
  function visit(parent) {
    for (const entry of readdirSync(join(dir,parent), {withFileTypes:true})) {
      const path = parent + entry.name;
      if (entry.isDirectory()) visit(path+"/");
      else if (entry.isFile() && lstatSync(join(dir,path)).size < 65536) paths.push(path);
      else throw Error("Custom entry");
    }
  }
  visit("");
  const hash = createHash("sha256");
  for (const path of paths.sort()) hash.update(path+"\0").update(readFileSync(join(dir,path)));
  return hash.digest("hex") === expected;
}

function retireAliases() {
  const root = join(homedir(), ".agents"), skills = join(root,"skills");
  const stat = path => lstatSync(path, {throwIfNoEntry:false});
  if (!stat(root)?.isDirectory() || !stat(skills)?.isDirectory()) return;
  let backup;
  for (const [entry, hash] of Object.entries(legacy)) {
    const dir = join(skills,entry);
    if (!stat(dir)) continue;
    let matched = false;
    try { matched = stat(dir).isDirectory() && original(dir,hash); } catch { /* keep unreadable files */ }
    if (!matched) {
      console.warn("Preserved custom skill", dir);
      continue;
    }
    backup ??= mkdtempSync(join(root,"broker-alias-backup-"));
    renameSync(dir,join(backup,entry));
  }
  if (backup) console.log("Legacy aliases backed up in", backup);
}

function previousSource(market) {
  const old = market.marketplaceSource;
  if (old?.sourceType === "local") return [old.source];
  if (old?.sourceType !== "git") throw Error("Cannot migrate an implicit or unmanaged marketplace.");
  // Codex writes the revision metadata on upgrade. Directly after
  // marketplace add, the actual checkout is the only source of the ref.
  let previousRef;
  try {
    const meta = JSON.parse(readFileSync(join(market.root,".codex-marketplace-install.json"),"utf8"));
    if (meta.sparse_paths?.length || meta.source !== old.source) throw Error("Custom marketplace. Switch it manually.");
    previousRef = meta.ref_name;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const git = (...cmd) => execFileSync("git",["--git-dir",join(market.root,".git"),...cmd],
      {encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
    const head = git("rev-parse","--abbrev-ref","HEAD");
    previousRef = head === "HEAD" ? git("tag","--points-at","HEAD","--list","dist-v*") : head;
    if (!previousRef) throw Error("Unknown Git ref. Switch this custom checkout manually.");
  }
  if (old.source !== source || (previousRef && previousRef !== "stable" && !/^dist-v\d+\.\d+\.\d+$/.test(previousRef))) {
    throw Error("Custom Git source. Switch this marketplace manually.");
  }
  return [old.source,...(previousRef ? ["--ref",previousRef] : [])];
}

function main() {
  if (args.help) return console.log("node install.mjs [--migrate] [--ref stable|dist-vX.Y.Z | --local DIR]   or   node install.mjs --update");
  const ref = args.ref ?? "stable";
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 19)) throw Error("Broker requires Node.js 22.19+.");
  executable = resolveCodexExecutable();
  if (args.update) {
    if (args.migrate || args.ref || args.local) throw Error("Run --update separately.");
    check(codex(["marketplace","upgrade",name]));
    console.log("Marketplace checked. In an existing chat verify $broker status. For hook_unconfirmed, review /hooks and reload the host configuration after active work finishes. Never treat a failed check as a successful switch.");
    return;
  }
  if ((args.local && args.ref) || (!args.local && ref !== "stable" && !/^dist-v\d+\.\d+\.\d+$/.test(ref))) {
    throw Error("Use stable, a dist-vX.Y.Z tag or --local DIR.");
  }
  const target = args.local ? [resolve(args.local)] : [source,"--ref",ref];
  const current = codex(["marketplace","list"]).marketplaces.find(m => m.name === name);
  if (current && !args.migrate) throw Error("Marketplace already exists. Use --update or explicitly switch with --migrate.");
  const previous = current && previousSource(current);
  if (previous || args.local) {
    const home = join(scratch,"probe");
    mkdirSync(home,{mode:0o700});
    install(target,home);
  }
  if (previous) codex(["marketplace","remove",name]);
  try {
    install(target);
  } catch (error) {
    if (previous) {
      console.warn("Restoring the previous marketplace.");
      if (codex(["marketplace","list"]).marketplaces.some(m=>m.name===name)) codex(["marketplace","remove",name]);
      codex(["marketplace","add",...previous]);
      codex(["add",ids[0]]);
      if (previous.includes("--ref")) codex(["add",ids[1]]);
    }
    throw error;
  }
  if (args.migrate) retireAliases();
  console.log("Review the three broker-hooks commands in /hooks. Trust only with explicit approval.");
  console.log('For new trusted providers, use "maxAccess": "inherit". Coding, test and debug workers can inherit Full Access. Exploration, review and research stay read-only.');
  console.log("Existing routes are unchanged. Check the default model, available and maxAccess with $broker status in each client. No host process was restarted.");
}

if (import.meta.main === undefined) throw Error("Use Node.js 22.19+ or a newer supported LTS.");
if (import.meta.main) {
  ({values: args} = parseArgs({ options: {
    migrate:{type:"boolean"}, local:{type:"string"}, ref:{type:"string"},
    update:{type:"boolean"}, help:{type:"boolean"},
  }}));
  scratch = mkdtempSync(join(tmpdir(), "broker-install-"));
  try { main(); }
  catch (e) { console.error(e.message); process.exitCode=1; }
  finally { rmSync(scratch,{recursive:true,force:true,maxRetries:5}); }
}
