import { Signal } from "./signals.js";
import { prefix, Reports } from "#shared/coordination/reports";
import { ParentDelivery } from "./parent.js";
const critical = new Set(["blocker", "interaction", "undelivered", "history_error", "partial", "review", "failed", "interface", "resolved", "finding", "milestone", "commentary", "completed"]);
// A Code Mode caller may preview each message independently. Split only at
// delivery so a logical report shares one sequence, budget and acknowledgement.
export function deliveryParts(mail) {
    if (mail.parentDelivery === "accepted")
        return [{ ...mail, message: "Queued. If missing, use read_report." }];
    if (mail.message.length <= 320)
        return [mail];
    const chunks = [];
    for (let offset = 0; offset < mail.message.length;) {
        const chunk = prefix(mail.message.slice(offset), 320);
        chunks.push(chunk);
        offset += chunk.length;
    }
    return chunks.map((message, index) => ({ ...mail, message, part: index + 1, parts: chunks.length }));
}
// One queue per controller. Read-only observations never acknowledge delivery.
// Keep a bounded replay window for concurrently subscribed waits.
export class Mailbox {
    signal;
    reports = new Reports();
    parent = new ParentDelivery();
    context = new Map();
    contracts = new Map();
    messages = [];
    #recent = [];
    #lost = new Set();
    #omitted = 0;
    #lastNotice = 0;
    sequence = 0;
    lastSummary = "";
    terminalKeys = new WeakMap();
    receipts = new Map();
    constructor(session) { this.signal = new Signal(session); }
    post(data, terminal) {
        const old = this.messages.find(m => m.agentId === data.agentId && m.kind === "progress");
        if (data.kind === "progress") {
            if (old) {
                old.message = data.message;
                return false;
            }
            if (Date.now() - this.#lastNotice < 30_000)
                return false;
            this.#lastNotice = Date.now();
        }
        else if (old && (terminal || critical.has(data.kind))) {
            this.messages.splice(this.messages.indexOf(old), 1);
            const index = this.#recent.indexOf(old);
            if (index >= 0)
                this.#recent.splice(index, 1);
        }
        const item = { ...data, seq: ++this.sequence };
        this.messages.push(item);
        this.#recent.push(item);
        if (this.#recent.length > 128)
            this.#recent.shift();
        if (this.messages.length > 256) {
            let index = this.messages.findIndex(m => !critical.has(m.kind));
            if (index < 0 && this.messages.length > 1024) {
                index = Math.max(0, this.messages.findIndex(m => m.kind !== "blocker" && m.kind !== "interaction"));
            }
            if (index >= 0) {
                const removed = this.messages.splice(index, 1)[0];
                this.#omitted++;
                if (this.#lost.size < 64)
                    this.#lost.add(removed.agentId);
            }
        }
        if (!item.parentDelivery && item.kind !== "progress")
            this.signal.set(true);
        return item;
    }
    since(cursor) {
        return this.#recent.filter(m => m.seq > cursor);
    }
    read(consume, replay = []) {
        const updates = [];
        let budget = 7200;
        // Preserve per-agent order, including a contract rollback. If an earlier
        // waiter drained a new message, its fellow subscriber still gets a copy.
        const pending = this.messages.slice();
        for (const m of replay)
            if (!pending.includes(m))
                pending.push(m);
        pending.sort((a, b) => Number(a.kind === "progress") - Number(b.kind === "progress") || a.seq - b.seq);
        for (const m of pending) {
            const cost = Buffer.byteLength(JSON.stringify(deliveryParts(m)));
            if (budget < cost && updates.length)
                break;
            updates.push(m);
            budget -= cost;
        }
        const missed = this.#omitted ? { omittedUpdates: this.#omitted, affectedAgents: [...this.#lost] } : {};
        if (consume) {
            for (const m of updates) {
                const index = this.messages.indexOf(m);
                if (index >= 0)
                    this.messages.splice(index, 1);
            }
            this.#omitted = 0;
            this.#lost.clear();
            if (updates.length)
                this.signal.set(this.messages.some(m => m.kind !== "progress" && m.parentDelivery !== "pending" && m.parentDelivery !== "accepted"));
        }
        return { ...missed, ...(updates.length ? { updates } : {}), ...(this.messages.length && (consume || pending.length > updates.length) ? { moreUpdates: true } : {}) };
    }
}
