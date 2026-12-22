import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
function hash(text) {
    return createHash("sha256").update(text).digest("hex");
}
// Only the prompt hook writes intent. The MCP server can confirm the current
// generation, never recreate a withdrawn request or enable another conversation.
function marker(thread, create = false) {
    if (!thread.trim())
        throw new Error("Missing thread");
    const dir = path.join(homedir(), ".local", "state", "mixagents-broker", "enabled");
    if (create)
        mkdirSync(dir, { recursive: true, mode: 0o700 });
    const info = lstatSync(dir);
    if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))) {
        throw new Error("Unsafe Broker state directory");
    }
    return path.join(dir, hash(thread));
}
function read(file) {
    try {
        const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const info = fstatSync(fd);
            if (!info.isFile() || info.size > 160 || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077)))
                return "";
            return readFileSync(fd, "utf8");
        }
        finally {
            closeSync(fd);
        }
    }
    catch {
        return "";
    }
}
function write(file, text) {
    const temp = file + "." + randomUUID();
    writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
}
function clear(file) {
    try {
        unlinkSync(file);
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
    }
}
function state(thread) {
    if (!thread)
        return;
    try {
        const file = marker(thread);
        const value = read(file);
        // A bare UUID is the previous release's opt-in. Recheck it before use.
        const match = /^([a-f0-9-]{36})(?: (new|keep) ([a-f0-9]{64}))?$/.exec(value);
        if (!match)
            return;
        const token = match[1];
        const confirmation = read(file + ".mode");
        const active = confirmation === token;
        const opted = match[2] !== "new" || active || confirmation === "paused " + token;
        return { file, token, turn: match[3], opted, active, refused: confirmation === "denied " + token };
    }
    catch {
        return;
    }
}
export { hash, marker, read, write, clear, state };
