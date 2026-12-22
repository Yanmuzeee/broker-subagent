import type { JsonObject } from "./types.js";
export declare const TASK_EXTENSION = "io.modelcontextprotocol/tasks";
export declare const TASK_PROTOCOL = "2026-07-28";
export declare class WaitTasks {
    #private;
    start(session: string, run: (signal: AbortSignal) => Promise<() => JsonObject>, progress: () => string): {
        resultType: string;
        status: string;
        result: JsonObject;
        taskId: unknown;
        createdAt: string;
        lastUpdatedAt: string;
        ttlMs: number;
    } | {
        resultType: string;
        status: string;
        statusMessage: string;
        pollIntervalMs: number;
        taskId: unknown;
        createdAt: string;
        lastUpdatedAt: string;
        ttlMs: number;
    };
    get(id: unknown, session: string): {
        status: string;
        result: JsonObject;
        resultType: string;
        taskId: unknown;
        createdAt: string;
        lastUpdatedAt: string;
        ttlMs: number;
    } | {
        status: string;
        statusMessage: string;
        pollIntervalMs: number;
        resultType: string;
        taskId: unknown;
        createdAt: string;
        lastUpdatedAt: string;
        ttlMs: number;
    };
    cancel(id: unknown, session: string): {
        resultType: string;
    };
    close(): void;
}
