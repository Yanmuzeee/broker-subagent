import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import {join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";

const pkg = fileURLToPath(new URL("../",import.meta.url));
const root = resolve(pkg,"../..");
const out = join(root,"release");
const market = join(out,"marketplace");
const json = p => JSON.parse(readFileSync(p,"utf8"));
const version = json(join(pkg,"package.json")).version;
const catalog = ".agents/plugins/marketplace.json";
const manifest = json(join(root,catalog));
assert.deepEqual(manifest.plugins.map(p=>p.name),["broker-subagent","broker-hooks"]);
assert.match(version,/^\d+\.\d+\.\d+$/);
if (process.env.RELEASE_TAG) assert.equal(process.env.RELEASE_TAG, "codex-v"+version);
if (existsSync(out)) {
  assert.ok(existsSync(join(out,".broker-build")), "Refusing to replace a foreign release directory");
  rmSync(out,{recursive:true});
}
mkdirSync(market,{recursive:true});
writeFileSync(join(out,".broker-build"),version+"\n");
for (const f of [catalog,".github/CONTRIBUTING.md","LICENSE","README.md","README.en.md","SECURITY.md","docs/release.md","docs/integrations.md",
    "packages/broker/SECURITY.md","packages/broker/README.md","packages/broker/README.zh-CN.md",
    "prompts/install-with-codex.md","packages/broker/examples/broker.example.json",
    "packages/broker/docs/design.md","packages/broker/examples/codex-delegation.md","packages/broker/examples/broker.subagent.json"]) {
  cpSync(join(root,f),join(market,f));
}
cpSync(join(pkg,"scripts/install.mjs"),join(market,"install.mjs"));
cpSync(join(pkg,"scripts/install.mjs"),join(market,"packages/broker/scripts/install.mjs"));
cpSync(join(pkg,"scripts/install.mjs"),join(out,"install.mjs"));
const assets = ["install.mjs"];
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
for (const {name,source} of manifest.plugins) {
  assert.equal(source.path, "./packages/broker/plugin/"+name);
  const sourceDir=join(root,source.path), dest=join(market,source.path);
  const meta=json(join(sourceDir,"package.json"));
  const id=name+"-"+meta.version;
  assert.equal(json(join(sourceDir,".codex-plugin/plugin.json")).version,id);
  if (name==="broker-subagent") assert.equal(meta.version,version);
  const [bundle]=JSON.parse(execFileSync(process.execPath,[process.env.npm_execpath,"pack",
    "--json","--ignore-scripts","--pack-destination",out,sourceDir],{cwd:pkg,encoding:"utf8"}));
  assert.equal(bundle.filename,id+".tgz");
  assets.push(bundle.filename);
  mkdirSync(dest,{recursive:true});
  execFileSync("tar",["-xzf",join(out,bundle.filename),"--strip-components=1","-C",dest]);
  const included = bundle.files.map(f=>f.path).sort();
  const fingerprint = createHash("sha256");
  for (const file of included) {
    assert(!/(^|\/)(\.env|node_modules|credentials\.json|broker\.json|config\.toml|\.git|[^/]+\.(?:pem|key|sqlite|log))($|\/)/.test(file),file);
    const bytes = readFileSync(join(dest,file));
    assert(bytes.equals(readFileSync(join(sourceDir,file))),file);
    fingerprint.update(file+"\0"+digest(bytes)+"\n");
  }
  const sum = fingerprint.digest("hex");
  if (name === "broker-hooks") {
    const lock = {version:meta.version,sha256:sum};
    const lockFile = join(pkg,"hooks.lock.json");
    if (process.argv.includes("--record-hooks")) writeFileSync(lockFile,JSON.stringify(lock,null,2)+"\n");
    assert.deepEqual(lock,json(lockFile),"Review and version the changed hook bundle before publishing");
  }
  console.log(id,included.length,"files",sum);
}
const tarball = "broker-subagent-"+version+"-marketplace.tar.gz";
execFileSync("tar",["-czf",join(out,tarball),"-C",market,"."]);
assets.push(tarball);
writeFileSync(join(out,"SHA256SUMS"),assets.sort().map(name=>digest(readFileSync(join(out,name)))+"  "+name+"\n").join(""));
assert.equal(readdirSync(join(market,"packages/broker/plugin")).length,2);
