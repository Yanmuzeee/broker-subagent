import { openTurnChannel } from "./parent.js";
type Status = "inProgress" | "failed" | "interrupted" | "completed";
export declare class TurnSource {
    #private;
    readonly thread: string;
    readonly turn: string;
    readonly connect: typeof openTurnChannel;
    constructor(thread: string, turn: string, connect?: typeof openTurnChannel);
    read(): Promise<Status | undefined>;
    close(): void;
}
export declare class TurnWatch {
    #private;
    readonly source: Pick<TurnSource, "read" | "close">;
    readonly interested: () => boolean;
    readonly changed: () => void;
    readonly retired: () => void;
    readonly now: () => number;
    get stopped(): boolean;
    get holding(): boolean;
    constructor(source: Pick<TurnSource, "read" | "close">, interested: () => boolean, changed: () => void, retired: () => void, now?: () => number);
    refresh(): Promise<void>;
    close(): void;
}
export declare function canObserve(thread: string, turn: string): boolean;
export {};
