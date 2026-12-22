export declare const MAX_BATCH_SIZE = 12;
export interface Assignment {
    task: unknown;
    access?: unknown;
    reasoningEffort?: unknown;
}
export declare function scrub(text: string, known?: readonly string[], limit?: number): string;
export declare const ROLES: {
    explorer: string;
    implementer: string;
    reviewer: string;
    tester: string;
    debugger: string;
    researcher: string;
};
export type Role = keyof typeof ROLES;
export type Outcome = "ready" | "blocked" | "partial" | "review" | "failed" | "interrupted";
export declare const OUTCOMES: Outcome[];
export interface Work extends Assignment {
    role: Role;
    requireReview: boolean;
    keepBackground: boolean;
    scope: string;
    task: string;
    name: string;
    named: boolean;
    dependsOn: string[];
    owns: string[];
    reuse: boolean;
}
export declare function overlaps(left: string[], right: string[]): boolean;
export declare function parseWork(items: unknown): Work[];
