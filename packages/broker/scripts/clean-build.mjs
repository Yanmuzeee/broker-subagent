import { rm } from "node:fs/promises";

// Never ship files left over from an earlier build of the other plugin.
for (const name of ["broker-subagent", "broker-hooks"]) {
  await rm(new URL(`../plugin/${name}/dist/`, import.meta.url), {recursive: true, force: true});
}
