import { type Role, type Outcome } from "#shared/coordination/handoff";
import type { AgentSnapshot } from "./types.js";
export interface SavedAgent {
    agentId: string;
    name: string;
    named: boolean;
    role?: Role;
    outcome?: Outcome;
    scope?: string;
    keepBackground?: boolean;
    requireReview?: boolean;
    cwd: string;
    owns: string[];
    dependsOn: string[];
    route: string;
    model: string;
    provider: string;
    status: AgentSnapshot["status"];
    progress?: string;
    progressAt?: number;
    activity?: NonNullable<AgentSnapshot["activity"]>;
    streamEvents?: number;
    reasoningEffort?: NonNullable<AgentSnapshot["reasoningEffort"]>;
    updatedAt: number;
    resultKey?: string;
}
export declare class TeamHistory {
    #private;
    constructor(dataDir: string);
    save(session: string, data: SavedAgent): void;
    acknowledge(session: string, agentId: string, key: string): void;
    unread(session: string, record: SavedAgent): boolean;
    get(session: string, agentId: string): SavedAgent | undefined;
    list(session: string): SavedAgent[];
}
