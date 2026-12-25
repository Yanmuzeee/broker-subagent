import { randomUUID } from "node:crypto";
import { hash, marker, clear, read, write, state } from "./control-state.js";
// Codex reuses the turn ID for steering. Remember the last turn even when
// there is no opt-in, without creating anything recognizable as a grant.
export function submitControl(thread, turn, cmd) {
    const previous = state(thread);
    const file = previous?.file ?? marker(thread, true);
    const turnHash = hash(turn);
    const sameTurn = (previous?.turn ?? read(file + ".turn")) === turnHash;
    if (cmd === "off") {
        clear(file);
        // A fresh fence stops old workers even across rapid off/on/off. Only
        // a manual interrupt latches the turn itself against a later explicit on.
        if (sameTurn && read(file + ".stop") !== turnHash)
            write(file + ".stop", "off " + randomUUID());
        clear(file + ".mode");
        write(file + ".turn", turnHash);
        return sameTurn ? "steered-off" : "off";
    }
    if (previous && sameTurn) {
        // A pending opt-in, or an existing opt-in, covers later input in this turn.
        // A denied opt-in stays denied and must not be replaced or persisted.
        return previous.refused ? "off" : "steered";
    }
    if (previous && !previous.opted) {
        // Pending or rejected intent from an earlier turn is stale.
        clear(file);
        clear(file + ".mode");
    }
    if (!previous?.opted && cmd !== "on") {
        if (!sameTurn)
            write(file + ".turn", turnHash);
        return "off";
    }
    // A submitted message may also change effort. Never use an earlier turn's
    // clearance for background work before receiving fresh host metadata.
    write(file, [randomUUID(), previous?.opted ? "keep" : "new", turnHash].join(" "));
    return sameTurn ? "steered" : "initial";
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
