import { mkdir, readFile, writeFile } from "node:fs/promises";
import { Resvg } from "@resvg/resvg-js";

const id = (await readFile(new URL("../icons/active.txt", import.meta.url), "utf8")).trim();
if (!/^(0[1-9]|10)$/.test(id)) throw new Error("Select one icon from 01 to 10");
const source = await readFile(new URL(`../icons/${id}.svg`, import.meta.url));
const root = new URL("../plugin/broker-subagent/", import.meta.url);

const targets = ["", ...["broker", "broker-on", "broker-off", "broker-status"]
  .map(name => `skills/${name}/`)];
for (const [file, value] of [["icon.png", 64], ["logo.png", 256]]) {
  const png = new Resvg(source, { fitTo: { mode: "width", value } }).render().asPng();
  for (const target of targets) {
    const dir = new URL(`${target}assets/`, root);
    await mkdir(dir, { recursive: true });
    await writeFile(new URL(file, dir), png);
  }
}
