// Installed plugins cannot assume the source tree or its node_modules exist.
import { cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
const origin = path.dirname(createRequire(import.meta.url).resolve("ws/package.json"));
const target = fileURLToPath(new URL("../plugin/broker-subagent/dist/ws/", import.meta.url));
await mkdir(target, {recursive:true});
for (const file of ["LICENSE", "index.js", "package.json", "lib"]) {
  await cp(path.join(origin,file), path.join(target,file), {recursive:true});
}
