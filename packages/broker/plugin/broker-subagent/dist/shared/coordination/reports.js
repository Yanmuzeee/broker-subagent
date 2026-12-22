import { createHash } from "node:crypto";
import { BrokerError } from "./errors.js";
// Work in JS string offsets so Code Mode can join pages exactly. Avoid broken
// surrogate pairs even when a boundary falls in the middle of an emoji.
export function prefix(text, limit) {
    if (text.length <= limit)
        return text;
    return text.slice(0, /[\uD800-\uDBFF]/.test(text[limit - 1]) ? limit - 1 : limit);
}
export const INLINE = 1500;
// The host limits serialized tool output. Counting characters alone loses
// middle text on CJK-heavy pages even when the MCP server returned it intact.
const PAGE_BYTES = 6912;
export function reportPage(text) {
    let size = 0;
    let end = 0;
    for (const char of text) {
        const code = char.charCodeAt(0);
        size += code < 32 ? 6 : char === '"' || char === "\\" ? 2 : Buffer.byteLength(char);
        if (size > PAGE_BYTES || end + char.length > 4096)
            break;
        end += char.length;
    }
    return text.slice(0, end);
}
const MAX_CHARS = 8 * 1024 * 1024;
const MAX_REPORTS = 1024;
// One instance per controller. Only redacted text is accepted. These are
// immutable evidence snapshots, never prompts, replayable tasks or permissions.
export class Reports {
    #items = new Map();
    #size = 0;
    #expired = 0;
    save(agentId, kind, text, assignment) {
        const identity = assignment ? [agentId, kind, text, assignment] : [agentId, kind, text];
        const reportId = createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 24);
        if (this.#items.has(reportId))
            return reportId;
        // Prefer evicting already returned reports. Never silently discard an
        // undelivered handoff, even in a prolonged burst.
        while (this.#items.size && (this.#size + text.length > MAX_CHARS || this.#items.size >= MAX_REPORTS)) {
            const oldest = this.#items.values().next().value;
            const drop = [...this.#items.values()].find(r => r.accepted || r.delivered === r.text.length) ?? oldest;
            this.#items.delete(drop.reportId);
            if (!drop.accepted && drop.delivered < drop.text.length)
                this.#expired++;
            this.#size -= drop.text.length;
        }
        this.#items.set(reportId, { reportId, agentId, kind, text, delivered: text.length <= INLINE ? text.length : 0 });
        this.#size += text.length;
        return reportId;
    }
    accepted(id) {
        const report = this.#items.get(id);
        if (report)
            report.accepted = true;
    }
    wasAccepted(id) {
        return this.#items.get(id)?.accepted === true;
    }
    pending(limit = 8) {
        const pending = [...this.#items.values()].filter(r => !r.accepted && r.delivered < r.text.length);
        return {
            ...(pending.length ? { pendingReports: pending.slice(0, limit).map(r => ({
                    reportId: r.reportId, agentId: r.agentId, kind: r.kind, offset: r.delivered, totalChars: r.text.length,
                })), pendingReportCount: pending.length } : {}),
            ...(this.#expired ? { expiredReports: this.#expired } : {}),
        };
    }
    readCompletely(id) {
        const report = this.#items.get(id);
        return !!report && report.readThrough === report.text.length;
    }
    needsRead(id) {
        const report = this.#items.get(id);
        return !!report && report.delivered < report.text.length;
    }
    pendingFor(agentId) {
        for (const r of this.#items.values()) {
            if (r.agentId === agentId && !r.accepted && r.delivered < r.text.length)
                return r.reportId;
        }
    }
    read(id, start) {
        if (id !== undefined && (typeof id !== "string" || !id)) {
            throw new BrokerError("invalid_input", "Expected a reportId");
        }
        const report = id === undefined
            ? [...this.#items.values()].find(r => !r.accepted && r.delivered < r.text.length)
            : this.#items.get(id);
        if (!report) {
            if (id === undefined && start === undefined)
                return { done: true, ...this.pending() };
            throw new BrokerError("report_unavailable", "Report unavailable in this chat. For the latest handoff, wait on its single agent ID.");
        }
        const offset = start ?? (id === undefined ? report.delivered : 0);
        if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
            offset >= report.text.length || /[\uDC00-\uDFFF]/.test(report.text[offset])) {
            throw new BrokerError("invalid_input", "Invalid offset. Use the returned nextOffset.");
        }
        const text = reportPage(report.text.slice(offset));
        const end = offset + text.length;
        // Reading a tail out of order must not mark missing pages as delivered.
        if (offset <= (report.readThrough ?? 0))
            report.readThrough = Math.max(report.readThrough ?? 0, end);
        if (offset <= report.delivered)
            report.delivered = Math.max(report.delivered, end);
        return {
            reportId: report.reportId, agentId: report.agentId, kind: report.kind, offset,
            totalChars: report.text.length, text, done: end === report.text.length,
            ...(end < report.text.length ? { nextOffset: end } : {}), ...this.pending(1),
        };
    }
}
