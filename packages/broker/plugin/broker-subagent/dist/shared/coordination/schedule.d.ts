import { type Outcome, type Work } from "./handoff.js";
interface Job<T> {
    spec: Pick<Work, "name" | "dependsOn" | "owns">;
    state: "queued" | "opening" | "active" | "done";
    outcome?: Outcome;
    view?: {
        status: string;
    };
    resume?: boolean;
    prepared: {
        cwd: string;
    };
    batch: T[];
    accepted?: Set<T>;
}
export declare function prereqs<T extends Job<T>>(job: T): T[];
export declare function held<T extends Job<T>>(job: T): boolean;
export declare function waitingFor<T extends Job<T>>(job: T): T[];
export declare function conflicts<T extends Job<T>>(left: T, right: T): boolean;
export declare function schedule<T extends Job<T>>(job: T, jobs: Iterable<T>, slots: number): "failed" | "wait" | "start";
export {};
