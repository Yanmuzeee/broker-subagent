import type { AgentSnapshot } from "./types.js";
type Item = Record<string, unknown>;
export declare class TurnProgress {
    #private;
    private readonly cwd;
    constructor(cwd: string);
    plan(value: unknown): boolean | undefined;
    item(item: Item, finished: boolean): boolean | undefined;
    snapshot(active: boolean): Pick<AgentSnapshot, "progress" | "progressAt" | "stage" | "observation">;
}
export {};
