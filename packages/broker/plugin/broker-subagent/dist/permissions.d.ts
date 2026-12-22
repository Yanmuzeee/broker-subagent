import type { Access, RouteConfig } from "./types.js";
type Sandbox = Exclude<Access, "inherit"> | "danger-full-access";
type Rule = {
    root: string;
    access: "read" | "write";
};
export interface HostPermissions {
    rules: Rule[];
    sandbox: Sandbox;
    reviewer: "user" | "auto_review";
    cwd: string;
}
export declare function hostPermissions(meta: unknown): HostPermissions | undefined;
export declare function hostSandbox(host: HostPermissions, cwd: string): Sandbox;
export declare function workerPermissions(access: Access, route: RouteConfig, host: HostPermissions | undefined, cwd: string): {
    readonly sandbox: Sandbox;
    readonly approvalPolicy: "never" | "on-request";
    readonly approvalsReviewer: "user" | "auto_review";
};
export type WorkerPermissions = ReturnType<typeof workerPermissions>;
export declare function turnPermissions({ sandbox, ...approvals }: WorkerPermissions): {
    sandboxPolicy: {
        type: string;
        writableRoots?: never;
        networkAccess?: never;
        excludeTmpdirEnvVar?: never;
        excludeSlashTmp?: never;
    } | {
        type: string;
        writableRoots: never[];
        networkAccess: boolean;
        excludeTmpdirEnvVar: boolean;
        excludeSlashTmp: boolean;
    } | {
        type: string;
        networkAccess: boolean;
        writableRoots?: never;
        excludeTmpdirEnvVar?: never;
        excludeSlashTmp?: never;
    };
    approvalPolicy: "never" | "on-request";
    approvalsReviewer: "user" | "auto_review";
};
export {};
