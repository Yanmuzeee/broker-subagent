import type { ImageCacheView } from "#shared/images/image-cache";
export { MAX_BATCH_SIZE } from "#shared/coordination/handoff";
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | {
    [key: string]: JsonValue;
};
export type JsonObject = {
    [key: string]: JsonValue;
};
export type Access = "read-only" | "workspace-write" | "inherit";
export type AgentStatus = "starting" | "running" | "interrupted" | "completed" | "failed" | "not_found";
export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
export interface RouteConfig {
    id: string;
    description: string;
    provider: string;
    providerName: string;
    model: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    useWorkerCatalog?: boolean;
    imageCache?: "auto" | "off";
    baseUrl: string;
    envKey?: string;
    envHttpHeaders: Record<string, string>;
    tags: string[];
    maxAccess: Access;
    reasoningEffort?: ReasoningEffort;
}
export interface BrokerConfig {
    path: string;
    defaultRoute?: string;
    maxConcurrentAgents?: number;
    workspaceRoots: string[];
    dataDir: string;
    codexBin: string;
    routes: RouteConfig[];
}
export interface RouteView {
    imageCache?: ImageCacheView;
    id: string;
    description: string;
    provider: string;
    model: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    reasoningEffort?: ReasoningEffort;
    tags: string[];
    available: boolean;
    missingEnvironment: string[];
    maxAccess: Access;
    default: boolean;
}
export type CheckStage = "type_checking" | "testing" | "linting";
export type AgentStage = CheckStage | "processing" | "reasoning" | "writing" | "executing" | "exploring" | "editing" | "building" | "checking_changes" | "searching" | "queued" | "starting" | "retrying" | "compacting" | "waiting_for_review" | "waiting_for_dependencies" | "waiting_for_files" | "waiting_for_follow_up" | "waiting_for_controller" | "waiting_for_approval" | "waiting_for_command_approval" | "waiting_for_file_approval" | "waiting_for_permission_approval" | "waiting_for_input";
export interface AgentSnapshot {
    agentId: string;
    route: string;
    provider: string;
    model: string;
    reasoningEffort?: ReasoningEffort;
    status: AgentStatus;
    output?: string;
    error?: string;
    sandbox?: "read-only" | "workspace-write" | "danger-full-access";
    idleMs?: number;
    activity?: "reasoning" | "writing" | "tool" | "approval" | "processing";
    streamEvents?: number;
    progress?: string;
    progressAt?: number;
    observation?: {
        files: string[];
        checks: string[];
        commands: number;
        reads: string[];
        searches: number;
        plan?: string;
    };
    health?: {
        retries: number;
        retrying: boolean;
        lastError?: string;
        compacting: boolean;
        compactions: number;
        lastInputTokens?: number;
        lastOutputTokens?: number;
        contextWindow?: number;
        compactAt?: number;
    };
    terminals?: {
        stopped: number;
        retained: number;
        unverified?: boolean;
    };
    stage?: AgentStage;
    needsInteraction?: boolean;
}
export interface WaitResult {
    timedOut: boolean;
    agents: AgentSnapshot[];
}
export interface RuntimeMetadata {
    version: 1;
    runtimeId: string;
    access: Access;
    route: RouteConfig;
    createdAt: string;
}
export interface ProcessSpec {
    command: string;
    prefixArgs: string[];
    launcher?: "windows-command-script";
}
export interface ThreadTurn {
    id: string;
    status: "completed" | "interrupted" | "failed" | "inProgress";
    items?: unknown[];
    error?: unknown;
    completedAt?: unknown;
}
export interface ThreadRecord {
    id: string;
    modelProvider?: string;
    cwd?: string;
    status?: unknown;
    turns?: ThreadTurn[];
}
export interface PendingInteraction {
    method: string;
    params: Record<string, unknown>;
    access: "read-only" | "workspace-write" | "danger-full-access";
    resolve: (result: unknown) => void;
    reject: (error: Error) => void;
}
