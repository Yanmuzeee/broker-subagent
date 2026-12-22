import { unlink, writeFile } from "node:fs/promises";
import { signalPath } from "./notice-path.js";
export class Signal {
    session;
    #writes = Promise.resolve();
    constructor(session) {
        this.session = session;
    }
    set(on) {
        if (!this.session)
            return;
        this.#writes = this.#writes.then(async () => {
            const file = await signalPath(this.session);
            if (on)
                await writeFile(file, "", { flag: "wx", mode: 0o600 });
            else
                await unlink(file);
        }).catch(() => { }); // Missing hook support never breaks the MCP inbox.
    }
}
