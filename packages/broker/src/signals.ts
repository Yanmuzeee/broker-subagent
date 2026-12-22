import { unlink, writeFile } from "node:fs/promises";
import { signalPath } from "./notice-path.js";

export class Signal {
  #writes = Promise.resolve();
  constructor(readonly session: string) {}
  set(on: boolean): void {
    if (!this.session) return;
    this.#writes = this.#writes.then(async () => {
      const file = await signalPath(this.session);
      if (on) await writeFile(file, "", { flag: "wx", mode: 0o600 });
      else await unlink(file);
    }).catch(() => {}); // Missing hook support never breaks the MCP inbox.
  }
}
