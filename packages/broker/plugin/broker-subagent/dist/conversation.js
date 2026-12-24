import { BrokerError } from "#shared/coordination/errors";
import { hash, marker, read, state, write } from "./control-state.js";
export function resolveMode(thread, turn, effort) {
    const level = typeof effort === "string" ? effort.trim().toLowerCase() : "";
    const blockedBy = level === "ultra" ? "ultra" : !level ? "unknown_effort" : undefined;
    const current = state(thread);
    const stop = current ? read(current.file + ".stop") : "";
    const disabled = { enabled: false, blockedBy, token: undefined, stop, turnId: turn };
    if (!current || !turn || (current.turn && current.turn !== hash(turn)))
        return disabled;
    if (blockedBy) {
        write(current.file + ".mode", (current.opted ? "paused " : "denied ") + current.token);
        return disabled;
    }
    if (current.refused || stop === hash(turn))
        return disabled;
    if (!current.active)
        write(current.file + ".mode", current.token);
    return { enabled: true, blockedBy, token: current.token, stop, turnId: turn };
}
export function dispatchGuard(thread, mode) {
    if (mode.blockedBy === "ultra") {
        throw new BrokerError("broker_ultra", "Broker is unavailable with Ultra. Use native Codex delegation only.");
    }
    const disabled = () => new BrokerError("broker_disabled", "Broker is off, effort is unknown, or the dispatch expired. Do not enable or retry automatically.");
    if (!mode.enabled || !mode.token)
        throw disabled();
    const file = marker(thread) + ".stop";
    const interrupted = () => !!guard.watch?.stopped || read(file) !== mode.stop;
    const guard = Object.assign(() => {
        const current = state(thread);
        if (!current?.active || current.token !== mode.token || interrupted())
            throw disabled();
    }, { interrupted, generation: mode.token, turnId: mode.turnId });
    return guard;
}
