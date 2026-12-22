import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseAgentId } from "./app-server.js";
import { BrokerError } from "#shared/coordination/errors";
import { parseWork, ROLES, OUTCOMES } from "#shared/coordination/handoff";
const fields = new Set([
    "agentId", "name", "named", "cwd", "owns", "dependsOn", "route", "provider", "model",
    "status", "progress", "progressAt", "activity", "streamEvents", "reasoningEffort", "updatedAt",
    "role", "outcome", "scope", "keepBackground", "resultKey", "requireReview",
]);
function digest(key) {
    return createHash("sha256").update(key).digest("hex");
}
function safe(info) {
    return info && (!process.getuid || (info.uid === process.getuid() && !(Number(info.mode) & 0o077)));
}
function directory(dir, create) {
    if (create)
        mkdirSync(dir, { recursive: true, mode: 0o700 });
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (!info)
        return false;
    if (!safe(info) || !info.isDirectory())
        throw new BrokerError("unsafe_history", "Expected a private, user-owned team directory");
    return true;
}
function active(pid) {
    if (!Number.isSafeInteger(pid) || pid < 1)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
}
export class TeamHistory {
    #base;
    constructor(dataDir) {
        this.#base = path.join(dataDir, "teams");
    }
    #dir(session, create = false) {
        if (!session || !directory(this.#base, create))
            return;
        const dir = path.join(this.#base, digest(session));
        if (directory(dir, create))
            return dir;
    }
    save(session, data) {
        const dir = this.#dir(session, true);
        if (!dir)
            throw new BrokerError("history_unavailable", "Missing controller identity");
        const file = path.join(dir, digest(data.agentId) + ".json");
        const tmp = file + "." + randomUUID();
        try {
            writeFileSync(tmp, JSON.stringify({ version: 1, owner: digest(session), pid: process.pid, data }), { flag: "wx", mode: 0o600 });
            renameSync(tmp, file);
        }
        catch {
            try {
                unlinkSync(tmp);
            }
            catch { /* no temporary file */ }
            throw new BrokerError("history_unavailable", "Could not save this worker's conversation binding");
        }
    }
    #load(dir, name) {
        try {
            const fd = openSync(path.join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            let raw;
            try {
                const st = fstatSync(fd);
                if (!safe(st) || !st.isFile() || st.size > 96 * 1024)
                    return;
                raw = readFileSync(fd, "utf8");
            }
            finally {
                closeSync(fd);
            }
            const { version, owner, data, pid } = JSON.parse(raw);
            if (version !== 1 || owner !== path.basename(dir) ||
                !Object.keys(data).every(key => fields.has(key)) ||
                (data.resultKey !== undefined && (typeof data.resultKey !== "string" || !/^[a-f0-9-]{36}$/.test(data.resultKey))) ||
                (data.role !== undefined && (typeof data.role !== "string" || !Object.hasOwn(ROLES, data.role))) ||
                (data.outcome !== undefined && !OUTCOMES.includes(data.outcome)) ||
                (data.scope !== undefined && (typeof data.scope !== "string" || !/^[\w.-]{0,64}$/.test(data.scope))) ||
                [data.keepBackground, data.requireReview].some(v => v !== undefined && typeof v !== "boolean") ||
                (data.progress !== undefined && (typeof data.progress !== "string" || data.progress.length > 1001)) ||
                (data.progressAt !== undefined && (!Number.isSafeInteger(data.progressAt) || data.progressAt < 0)) ||
                (data.streamEvents !== undefined && (!Number.isSafeInteger(data.streamEvents) || data.streamEvents < 0)) ||
                (data.activity !== undefined && !["reasoning", "writing", "processing", "approval", "tool"].includes(data.activity)) ||
                (data.reasoningEffort !== undefined && !["low", "medium", "high", "xhigh", "max"].includes(data.reasoningEffort)) ||
                name !== digest(data.agentId) + ".json" || !path.isAbsolute(data.cwd) ||
                typeof data.name !== "string" || typeof data.named !== "boolean" ||
                !Array.isArray(data.owns) || !Array.isArray(data.dependsOn) ||
                !data.dependsOn.every((v) => typeof v === "string" && /^[A-Za-z][\w-]{0,47}$/.test(v)) ||
                !Number.isSafeInteger(data.updatedAt) || !["starting", "running", "completed", "interrupted", "failed", "not_found"].includes(data.status) ||
                ![data.route, data.provider, data.model].every(v => typeof v === "string"))
                return;
            parseAgentId(data.agentId);
            parseWork([{ task: "validate", name: data.name, owns: data.owns }]);
            if (["running", "starting"].includes(data.status) && !active(pid)) {
                data.status = "interrupted";
                data.outcome = "interrupted";
            }
            return data;
        }
        catch {
            return;
        } // Invalid records grant no access and never hide other valid workers.
    }
    // Receipts never rewrite the worker record. A late acknowledgment from a
    // prior turn cannot acknowledge the next result, even if the ID was reused.
    acknowledge(session, agentId, key) {
        const dir = this.#dir(session);
        if (!dir || this.get(session, agentId)?.resultKey !== key)
            return;
        const file = path.join(dir, digest(agentId) + ".seen");
        const tmp = file + "." + randomUUID();
        try {
            writeFileSync(tmp, key, { flag: "wx", mode: 0o600 });
            renameSync(tmp, file);
        }
        finally {
            try {
                unlinkSync(tmp);
            }
            catch { /* already renamed */ }
        }
    }
    unread(session, record) {
        if (!record.resultKey || ["running", "starting"].includes(record.status))
            return false;
        try {
            const dir = this.#dir(session);
            if (!dir)
                return true;
            const fd = openSync(path.join(dir, digest(record.agentId) + ".seen"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
                const info = fstatSync(fd);
                return !safe(info) || !info.isFile() || info.size !== 36 || readFileSync(fd, "utf8") !== record.resultKey;
            }
            finally {
                closeSync(fd);
            }
        }
        catch {
            return true;
        }
    }
    get(session, agentId) {
        const dir = this.#dir(session);
        if (dir)
            return this.#load(dir, digest(agentId) + ".json");
    }
    list(session) {
        const dir = this.#dir(session);
        if (!dir)
            return [];
        return readdirSync(dir).filter(n => /^[a-f0-9]{64}\.json$/.test(n))
            .map(n => this.#load(dir, n)).filter((v) => !!v)
            .sort((a, b) => b.updatedAt - a.updatedAt || a.agentId.localeCompare(b.agentId));
    }
}
