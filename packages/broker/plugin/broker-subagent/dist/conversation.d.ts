import type { TurnWatch } from "./turn-watch.js";
export type DispatchGuard = (() => void) & {
    interrupted?: () => boolean;
    generation?: string;
    turnId?: string;
    watch?: TurnWatch;
};
export declare const HOOK_RECOVERY = "No switch confirmation for this turn. Do not poll or claim a change. Check broker-hooks in /hooks and reload the host configuration before retrying.";
export declare function resolveMode(thread: string, turn: string, effort: unknown): {
    enabled: boolean;
    blockedBy: string | undefined;
    token: undefined;
    stop: string;
    turnId: string;
} | {
    enabled: boolean;
    blockedBy: undefined;
    token: string;
    stop: string;
    turnId: string;
};
export declare function dispatchGuard(thread: string, mode: ReturnType<typeof resolveMode>): DispatchGuard;
