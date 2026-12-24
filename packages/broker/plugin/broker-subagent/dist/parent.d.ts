import type { DispatchGuard } from "./conversation.js";
type Json = Record<string, unknown>;
export type Delivery = "accepted" | "fallback" | "uncertain";
export interface ParentMail {
    thread: string;
    check: DispatchGuard;
    worker: string;
    event: string;
    name: string;
    kind: string;
    text: string;
    final: boolean;
    reportId?: string;
    receipt?: string;
}
type Method = "initialize" | "thread/read" | "thread/turns/list" | "experimentalFeature/list" | "thread/inject_items";
export interface ParentChannel {
    request(method: Method, params: Json): Promise<Json>;
    close(): void;
}
export declare function openTurnChannel(): Promise<ParentChannel | undefined>;
export declare function parentCapability(): Promise<"available" | "fallback">;
export declare function injectEvidence(channel: ParentChannel, provider: string, mail: ParentMail, valid: () => boolean): Promise<Delivery>;
export declare class ParentDelivery {
    #private;
    enqueue(mail: ParentMail, valid: () => boolean): Promise<Delivery>;
    flush(): Promise<void>;
    close(): void;
}
export {};
