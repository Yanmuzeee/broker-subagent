import { randomUUID } from "node:crypto";
import { hash, marker, clear, write, state } from "./control-state.js";
// Codex runs UserPromptSubmit again for incoming user input with the active
// turn ID. Distinguish it without recording text, granting permission or
// rotating live grants. An unconfirmed opt-in is preserved only for its turn.
export function submitControl(thread, turn, cmd) {
    const previous = state(thread);
    if (cmd === "off") {
        const file = marker(thread, true);
        clear(file);
        clear(file + ".mode");
        return "off";
    }
    const turnHash = hash(turn);
    const sameTurn = previous?.turn === turnHash;
    if (previous && sameTurn) {
        // A pending opt-in, or an existing opt-in, covers later input in this turn.
        // A denied opt-in stays denied and must not be replaced or persisted.
        return previous.refused ? "off" : "steered";
    }
    if (previous && !previous.opted) {
        // Pending or rejected intent from an earlier turn is stale.
        const file = marker(thread, true);
        clear(file);
        clear(file + ".mode");
        if (cmd !== "on")
            return "off";
    }
    else if (!previous && cmd !== "on") {
        return "off";
    }
    // A submitted message may also change effort. Never use an earlier turn's
    // clearance for background work before receiving fresh host metadata.
    write(marker(thread, true), [randomUUID(), previous?.opted ? "keep" : "new", turnHash].join(" "));
    return "initial";
}
// Stopping a turn is independent of the opt-in preference. A stop also
// invalidates work from older turns of this chat, even across MCP processes.
export function recordInterrupt(thread, turn) {
    const current = state(thread);
    const interrupted = hash(turn);
    if (current?.turn && current.turn !== interrupted)
        return;
    write(marker(thread, true) + ".stop", interrupted);
}
