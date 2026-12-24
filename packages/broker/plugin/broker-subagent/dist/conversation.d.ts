import type { TurnWatch } from "./turn-watch.js";
export type DispatchGuard = (() => void) & {
    interrupted?: () => boolean;
    generation?: string;
    turnId?: string;
    watch?: TurnWatch;
};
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
