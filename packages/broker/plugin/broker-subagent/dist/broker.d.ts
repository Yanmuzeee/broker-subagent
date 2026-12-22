import type { DispatchGuard } from "./conversation.js";
import { type HostPermissions } from "./permissions.js";
import { type WorkerPort } from "./app-server.js";
import { type Elicitor } from "./interactions.js";
import type { AgentSnapshot, BrokerConfig, ProcessSpec, RouteConfig, RouteView, WaitResult } from "./types.js";
interface BrokerOptions {
    configPath?: string;
    environment?: NodeJS.ProcessEnv;
    processOverride?: ProcessSpec;
}
import type { Assignment } from "#shared/coordination/handoff";
export interface Dispatch {
    route?: unknown;
    cwd: unknown;
    clientRoots?: string[];
    check?: DispatchGuard;
    host?: HostPermissions | undefined;
}
export declare const MAX_WAIT_MS = 120000;
export declare const DEFAULT_WAIT_MS = 25000;
export declare const MIN_WAIT_MS = 10000;
export declare function waitTimeout(value: unknown): number;
export declare const FOREIGN_POLL_INTERVAL_MS = 500;
export declare class Broker {
    #private;
    readonly config: BrokerConfig;
    private constructor();
    static create(options?: BrokerOptions): Promise<Broker>;
    routes(): RouteView[];
    prepare(input: Dispatch, assignments: Assignment[]): Promise<{
        cwd: string;
        route: RouteConfig;
        access: import("./types.js").Access;
        task: string;
        runtimeId: string;
        start: (text?: string, port?: WorkerPort) => Promise<AgentSnapshot>;
    }[]>;
    spawnAgent(input: Dispatch & Assignment): Promise<AgentSnapshot>;
    spawnBatch(input: Dispatch & {
        tasks: unknown;
    }): Promise<{
        agents: (AgentSnapshot | {
            status: string;
            code: string;
            error: string;
        })[];
    }>;
    prepareResume(agentId: string, dispatch: Dispatch): Promise<{
        cwd: string;
        route: RouteConfig;
        access: import("./types.js").Access;
        task: string;
        runtimeId: string;
        start: (text?: string, port?: WorkerPort) => Promise<AgentSnapshot>;
    }>;
    send(agentIdInput: unknown, messageInput: unknown, host?: HostPermissions, port?: WorkerPort, check?: DispatchGuard, urgent?: boolean): Promise<AgentSnapshot>;
    get freeSlots(): number;
    interruptAgent(agentIdInput: unknown): Promise<{
        previousStatus: AgentSnapshot["status"];
        agent: AgentSnapshot;
        providerMayContinue: boolean;
    }>;
    waitAgents(agentIdsInput: unknown, timeoutInput: unknown, options?: {
        elicit?: Elicitor;
        signal?: AbortSignal;
        waitForAll?: boolean;
        liveOwners?: Set<string>;
    }): Promise<WaitResult>;
    listAgents(): Promise<AgentSnapshot[]>;
    close(): Promise<void>;
}
export {};
