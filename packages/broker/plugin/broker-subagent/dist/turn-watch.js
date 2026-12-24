import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { openTurnChannel } from "./parent.js";
const isStatus = (v) => v === "inProgress" || v === "failed" || v === "interrupted" || v === "completed";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const graceMs = 30_000;
// CLI and Windows need no extra daemon. Use only the exact indexed status,
// never infer failure from a quiet log, a transient stream error or another turn.
async function historyStatus(thread, turn) {
    const home = process.env.CODEX_HOME || path.join(homedir(), ".codex");
    if (!path.isAbsolute(home))
        return;
    const file = path.join(home, "thread_history_1.sqlite");
    try {
        const info = await lstat(file);
        if (!info.isFile() || (process.getuid && info.uid !== process.getuid()))
            return;
        const { DatabaseSync } = await import("node:sqlite");
        const db = new DatabaseSync(file, { readOnly: true });
        try {
            const row = db.prepare("SELECT status FROM thread_turns WHERE thread_id = ? AND turn_id = ?").get(thread, turn);
            if (isStatus(row?.status))
                return row.status;
        }
        finally {
            db.close();
        }
    }
    catch { /* Missing, busy and incompatible histories are not terminal states. */ }
}
export class TurnSource {
    thread;
    turn;
    connect;
    #channel;
    #live = false;
    #closed = false;
    #retryAt = 0;
    constructor(thread, turn, connect = openTurnChannel) {
        this.thread = thread;
        this.turn = turn;
        this.connect = connect;
    }
    async read() {
        if (this.#closed || !uuid.test(this.thread) || !uuid.test(this.turn))
            return;
        try {
            if (!this.#channel && performance.now() >= this.#retryAt) {
                this.#retryAt = performance.now() + 5000;
                this.#channel = await this.connect();
                if (this.#closed) {
                    this.close();
                    return;
                }
            }
            if (this.#channel) {
                const { data } = await this.#channel.request("thread/turns/list", {
                    threadId: this.thread, limit: 4, sortDirection: "desc", itemsView: "notLoaded",
                });
                const match = Array.isArray(data) && data.find(row => row?.id === this.turn);
                if (match && isStatus(match.status)) {
                    this.#live = true;
                    return match.status;
                }
            }
        }
        catch {
            this.#channel?.close();
            this.#channel = undefined;
        }
        const status = await historyStatus(this.thread, this.turn);
        // A stale inProgress row cannot vouch for a live connection we lost.
        return this.#live && status === "inProgress" ? undefined : status;
    }
    close() {
        this.#closed = true;
        this.#channel?.close();
        this.#channel = undefined;
    }
}
// One watch per controller turn, shared by the entire batch and later sends.
// Holds are reversible. A stop is latched in memory on that turn's guards only.
export class TurnWatch {
    source;
    interested;
    changed;
    retired;
    now;
    #seen = false;
    #lostAt;
    #pending;
    #timer;
    #closed = false;
    #stopped = false;
    get stopped() { return this.#stopped; }
    get holding() { return this.#lostAt !== undefined && !this.#stopped; }
    constructor(source, interested, changed, retired, now = () => performance.now()) {
        this.source = source;
        this.interested = interested;
        this.changed = changed;
        this.retired = retired;
        this.now = now;
    }
    refresh() {
        if (this.#closed)
            return Promise.resolve();
        return this.#pending ??= this.#poll().finally(() => {
            this.#pending = undefined;
            if (!this.#closed)
                this.#timer = setTimeout(() => void this.refresh(), 1000).unref();
        });
    }
    async #poll() {
        clearTimeout(this.#timer);
        if (!this.interested()) {
            this.close();
            return;
        }
        const status = await this.source.read().catch(() => undefined);
        if (this.#closed)
            return;
        if (!this.interested()) {
            this.close();
            return;
        }
        const held = this.holding;
        if (status === "failed" || status === "interrupted")
            this.#stopped = true;
        else if (status === "completed") {
            this.#lostAt = undefined;
            this.close();
        }
        else if (status === "inProgress") {
            this.#seen = true;
            this.#lostAt = undefined;
        }
        else if (this.#seen) {
            this.#lostAt ??= this.now();
            if (this.now() - this.#lostAt >= graceMs)
                this.#stopped = true;
        }
        if (this.#stopped)
            this.close();
        if (this.#stopped || held !== this.holding)
            this.changed();
    }
    close() {
        if (this.#closed)
            return;
        this.#closed = true;
        clearTimeout(this.#timer);
        this.source.close();
        this.retired();
    }
}
export function canObserve(thread, turn) {
    return uuid.test(thread) && uuid.test(turn);
}
