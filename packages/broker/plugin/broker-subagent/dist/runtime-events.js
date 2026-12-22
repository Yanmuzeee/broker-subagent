function object(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}
const errors = new Set(["responseStreamDisconnected", "responseStreamConnectionFailed", "httpConnectionFailed",
    "responseTooManyFailedAttempts", "modelNotFound", "rateLimitExceeded", "serverOverloaded", "contextWindowExceeded",
    "unauthorized", "badRequest", "sandboxError", "usageLimitExceeded", "tooManyDenials", "internalServerError"]);
// Never infer ownership from a command name or OS pid. Check the App Server
// item for the current turn AND the exact terminal handle immediately before stop.
function temporary(command) {
    if (typeof command !== "string")
        return false;
    const plain = command.trim().replace(/^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (['"])(.*)\1$/, "$2");
    if (!/^[\w.\/:= -]+$/.test(plain) || /watch|serve|daemon|background|train|deploy|--ui\b/i.test(plain))
        return false;
    return /^(?:sleep \d{1,4}(?:\.\d+)?|(?:node --test|python3? -m (?:pytest|unittest)|pytest|go test|cargo test|tsc --noEmit)(?: [\w.\/:= -]*)?)$/.test(plain);
}
async function terminals(threadId, request) {
    const result = await request("thread/backgroundTerminals/list", { threadId, limit: 100 }, 2000);
    if (!object(result) || !Array.isArray(result.data) || result.nextCursor || !result.data.every(object)) {
        throw new Error("Could not verify background terminal ownership");
    }
    return result.data;
}
export class RuntimeEvents {
    health = { retries: 0, retrying: false, compacting: false, compactions: 0 };
    #temporary = new Map();
    #untrackedTemporary = new Set();
    #compacted = new Set();
    hasCommands = false;
    constructor(window, catalog) {
        if (window) {
            this.health.contextWindow = window;
            if (catalog)
                this.health.compactAt = Math.floor(window * 0.9);
        }
    }
    observe(method, params) {
        const h = this.health;
        if (method === "error" && object(params.error)) {
            const code = params.error.codexErrorInfo;
            const name = typeof code === "string" ? code : object(code) ? Object.keys(code)[0] : undefined;
            h.lastError = name && errors.has(name) ? name : "other";
            h.retrying = params.willRetry === true;
            if (h.retrying)
                h.retries++;
            return true;
        }
        if (method === "thread/tokenUsage/updated" && object(params.tokenUsage)) {
            const { last } = params.tokenUsage;
            if (object(last)) {
                if (Number.isSafeInteger(last.inputTokens))
                    h.lastInputTokens = Number(last.inputTokens);
                if (Number.isSafeInteger(last.outputTokens))
                    h.lastOutputTokens = Number(last.outputTokens);
            }
            h.retrying = false;
            return true;
        }
        if (!method.startsWith("item/"))
            return false;
        const recovered = h.retrying;
        h.retrying = false;
        const item = params.item;
        if (!object(item) || typeof item.id !== "string")
            return recovered;
        if (item.type === "contextCompaction") {
            h.compacting = method === "item/started";
            if (method === "item/completed" && !this.#compacted.has(item.id)) {
                h.compactions++;
                this.#compacted.add(item.id);
            }
            return true;
        }
        if (item.type === "commandExecution") {
            this.hasCommands = true;
            if (temporary(item.command)) {
                if (typeof params.turnId === "string") {
                    let owned = this.#temporary.get(params.turnId);
                    if (!owned) {
                        owned = new Set();
                        this.#temporary.set(params.turnId, owned);
                    }
                    owned.add(item.id);
                }
                else {
                    this.#untrackedTemporary.add(item.id);
                }
            }
        }
        return recovered;
    }
    // An item id is only proof of ownership for the turn that reported it.
    // Callers without a turn id retain the legacy unscoped check.
    #ownsItem(turnId, itemId) {
        if (turnId !== undefined)
            return this.#temporary.get(turnId)?.has(itemId) === true;
        if (this.#untrackedTemporary.has(itemId))
            return true;
        for (const owned of this.#temporary.values()) {
            if (owned.has(itemId))
                return true;
        }
        return false;
    }
    async cleanup(threadId, request, preserve, valid, turnId) {
        let stopped = 0, retained = 0;
        try {
            const list = await terminals(threadId, request);
            retained = list.length;
            for (const t of list) {
                if (preserve || typeof t.itemId !== "string" || !this.#ownsItem(turnId, t.itemId) ||
                    typeof t.processId !== "string" || !temporary(t.command) || !valid())
                    continue;
                const result = await request("thread/backgroundTerminals/terminate", { threadId, processId: t.processId }, 2000);
                if (object(result) && result.terminated === true) {
                    stopped++;
                    retained--;
                }
            }
            return { stopped, retained };
        }
        catch {
            return { stopped, retained, unverified: true };
        }
    }
    async unload(threadId, request, valid) {
        // An unsupported list operation is never evidence that no terminal exists.
        if (!valid() || (await terminals(threadId, request)).length || !valid())
            return false;
        const result = await request("thread/unsubscribe", { threadId }, 3000);
        return valid() && object(result) && (result.status === "unsubscribed" || result.status === "notLoaded");
    }
    // The thread is already unloaded in App Server, so no live turn or terminal
    // remains. Clear any subscription state this connection still holds.
    async release(threadId, request, valid) {
        if (!valid())
            return false;
        const result = await request("thread/unsubscribe", { threadId }, 3000);
        return valid() && object(result) &&
            (result.status === "unsubscribed" || result.status === "notLoaded" || result.status === "notSubscribed");
    }
}
