import type { AgentSnapshot } from "./types.js";
type Obj = Record<string, unknown>;
export type Request = (method: string, params: Obj, timeoutMs?: number) => Promise<unknown>;
export declare class RuntimeEvents {
    #private;
    readonly health: NonNullable<AgentSnapshot["health"]>;
    hasCommands: boolean;
    constructor(window?: number, catalog?: boolean);
    observe(method: string, params: Obj): boolean;
    cleanup(threadId: string, request: Request, preserve: boolean, valid: () => boolean, turnId?: string): Promise<{
        stopped: number;
        retained: number;
        unverified?: never;
    } | {
        stopped: number;
        retained: number;
        unverified: boolean;
    }>;
    unload(threadId: string, request: Request, valid: () => boolean): Promise<boolean>;
    release(threadId: string, request: Request, valid: () => boolean): Promise<boolean>;
}
export {};
