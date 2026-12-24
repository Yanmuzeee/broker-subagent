import type { DispatchGuard } from "./conversation.js";
import { EventEmitter } from "node:events";
import { type HostPermissions, type WorkerPermissions } from "./permissions.js";
import { ImageRelay } from "./image-relay.js";
import { RuntimeEvents } from "./runtime-events.js";
import { TurnProgress } from "./progress.js";
import type { Access, AgentSnapshot, PendingInteraction, ProcessSpec, RouteConfig, RuntimeMetadata, ThreadRecord } from "./types.js";
interface RuntimeSpec {
    images?: ImageRelay;
    checkCapacity: () => void;
    metadata: RuntimeMetadata;
    directory: string;
    process: ProcessSpec;
}
export interface WorkerPort {
    controllerStopped?(): boolean;
    bind(snapshot: AgentSnapshot, cwd: string): void;
    update(snapshot: AgentSnapshot, announce?: boolean, commentary?: string): void;
    message(args: unknown, callId?: string): string;
    registerNotice(notify: () => void): void;
    canRelease(): boolean;
    keepBackground: boolean;
    connect(activity: () => Pick<AgentSnapshot, "idleMs" | "activity" | "streamEvents">): void;
}
interface InternalAgent {
    port?: WorkerPort;
    progress?: TurnProgress;
    events?: RuntimeEvents;
    terminals?: AgentSnapshot["terminals"];
    retirement?: NodeJS.Timeout;
    retireGeneration?: number;
    retireBackoff?: number;
    retired?: boolean;
    unloading?: Promise<void>;
    stoppingTurn?: string;
    startingGuard?: DispatchGuard;
    interruptedAck?: boolean;
    permissions?: WorkerPermissions;
    threadId: string;
    cwd: string;
    status: AgentSnapshot["status"];
    activeTurnId?: string;
    stopTimer?: NodeJS.Timeout;
    output?: string;
    error?: string;
    ignoredTurnIds: Set<string>;
    interactions: PendingInteraction[];
    lastHeardAt?: number;
    activity?: NonNullable<AgentSnapshot["activity"]>;
    streamEvents?: number;
}
export declare function renderRuntimeConfig(route: RouteConfig, catalogPath?: string): string;
export declare function runtimeIdFor(route: RouteConfig, access: Access): string;
export declare function encodeAgentId(runtimeId: string, threadId: string): string;
export declare function parseAgentId(agentId: string): {
    runtimeId: string;
    threadId: string;
};
export declare class AppServerRuntime extends EventEmitter {
    #private;
    readonly spec: RuntimeSpec;
    constructor(spec: RuntimeSpec, environment?: NodeJS.ProcessEnv);
    get runtimeId(): string;
    get route(): RouteConfig;
    get access(): Access;
    get revision(): number;
    get activeCount(): number;
    start(): Promise<void>;
    stop(): Promise<void>;
    startAgent(task: string, cwd: string, host?: HostPermissions, port?: WorkerPort, check?: DispatchGuard): Promise<AgentSnapshot>;
    recover(threadId: string, team?: boolean): Promise<InternalAgent>;
    send(threadId: string, message: string, host: HostPermissions | undefined, route: RouteConfig, port?: WorkerPort, check?: DispatchGuard, urgent?: boolean): Promise<AgentSnapshot>;
    interrupt(threadId: string): Promise<{
        previousStatus: AgentSnapshot["status"];
        agent: AgentSnapshot;
    }>;
    snapshot(agent: InternalAgent): AgentSnapshot;
    /**
     * Observes a thread without taking writer control from a live owner. A
     * thread this process does not own is read, not resumed. Only an unsettled
     * turn is probed with thread/resume: a live owner refuses it, and otherwise
     * the owner is gone and this process takes over the thread. `liveOwners`
     * keeps the threads found owned elsewhere during one tool call, so a polling
     * wait probes each of them once.
     */
    snapshotFor(threadId: string, liveOwners?: Set<string>, team?: boolean): Promise<AgentSnapshot>;
    isAgentOwned(threadId: string): boolean;
    takeInteraction(threadId: string): PendingInteraction | undefined;
    listThreads(): Promise<ThreadRecord[]>;
}
export declare class RuntimeManager {
    #private;
    readonly images: ImageRelay;
    constructor(dataDir: string, codexBin: string, environment?: NodeJS.ProcessEnv, processOverride?: ProcessSpec, maxConcurrentAgents?: number, routes?: RouteConfig[]);
    get freeSlots(): number;
    forRoute(route: RouteConfig, access: Access): Promise<AppServerRuntime>;
    forAgent(agentId: string): Promise<{
        runtime: AppServerRuntime;
        threadId: string;
    }>;
    all(): Promise<AppServerRuntime[]>;
    close(): Promise<void>;
}
export {};
