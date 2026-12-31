import { BrokerError } from "#shared/coordination/errors";
import { hash, marker, read, state, write } from "./control-state.js";
import type { TurnWatch } from "./turn-watch.js";

export type DispatchGuard = (() => void) & { interrupted?: () => boolean; generation?: string; turnId?: string; watch?: TurnWatch };

export const HOOK_RECOVERY = "No switch confirmation for this turn. Do not poll or claim a change. Check broker-hooks in /hooks and reload the host configuration before retrying.";

function offTurn(thread: string) {
  try { return read(marker(thread) + ".turn"); }
  catch { return ""; }
}

export function resolveMode(thread: string, turn: string, effort: unknown) {
  const level = typeof effort === "string" ? effort.trim().toLowerCase() : "";
  const blockedBy = level === "ultra" ? "ultra" : !level ? "unknown_effort" : undefined;
  const current = state(thread);
  const stop = current ? read(current.file + ".stop") : "";
  const disabled = { enabled: false, blockedBy, token: undefined, stop, turnId:turn };
  if (!thread || !turn) return disabled;
  const turnHash = hash(turn);
  // Only the submission hook can confirm this turn, including an ordinary OFF.
  if ((current ? current.turn : offTurn(thread)) !== turnHash) {
    return { ...disabled, blockedBy: blockedBy ?? "hook_unconfirmed" };
  }
  if (!current) return disabled;
  if (blockedBy) {
    write(current.file + ".mode", (current.opted ? "paused " : "denied ") + current.token);
    return disabled;
  }
  if (stop === turnHash) return { ...disabled, blockedBy: "controller_stopped" };
  if (current.refused) return { ...disabled, blockedBy: "activation_denied" };
  if (!current.active) write(current.file + ".mode", current.token);
  return { enabled: true, blockedBy, token: current.token, stop, turnId:turn };
}

export function dispatchGuard(thread: string, mode: ReturnType<typeof resolveMode>): DispatchGuard {
  if (mode.blockedBy === "ultra") {
    throw new BrokerError("broker_ultra", "Broker is unavailable with Ultra. Use native Codex delegation only.");
  }
  const disabled = () => new BrokerError("broker_disabled",
    "Broker is off, effort is unknown, or the dispatch expired. Do not enable or retry automatically.");
  if (mode.blockedBy === "hook_unconfirmed") throw new BrokerError("broker_disabled", HOOK_RECOVERY);
  if (!mode.enabled || !mode.token) throw disabled();
  const file = marker(thread) + ".stop";
  const interrupted = ():boolean => !!guard.watch?.stopped || read(file) !== mode.stop;
  const guard: DispatchGuard = Object.assign(() => {
    const current = state(thread);
    if (!current?.active || current.token !== mode.token || interrupted()) throw disabled();
  }, { interrupted, generation:mode.token, turnId:mode.turnId });
  return guard;
}
