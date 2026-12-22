import { Signal } from "./signals.js";
import { Reports } from "#shared/coordination/reports";
import { ParentDelivery, type Delivery } from "./parent.js";
export interface Mail {
    seq: number;
    kind: string;
    from: string;
    agentId: string;
    message: string;
    reportId?: string;
    truncated?: boolean;
    parentDelivery?: Delivery | "pending";
    to?: string;
}
export declare function deliveryParts(mail: Mail): {
    message: string;
    seq: number;
    kind: string;
    from: string;
    agentId: string;
    reportId?: string;
    truncated?: boolean;
    parentDelivery?: Delivery | "pending";
    to?: string;
}[];
export declare class Mailbox {
    #private;
    readonly signal: Signal;
    readonly reports: Reports;
    readonly parent: ParentDelivery;
    readonly context: Map<string, string>;
    readonly contracts: Map<string, Map<string, string>>;
    readonly messages: Mail[];
    sequence: number;
    lastSummary: string;
    readonly terminalKeys: WeakMap<Mail, string>;
    readonly receipts: Map<string, {
        agentId: string;
        key: string;
    }>;
    constructor(session: string);
    post(data: Omit<Mail, "seq">, terminal: boolean): Mail | false;
    since(cursor: number): Mail[];
    read(consume: boolean, replay?: Mail[]): {
        moreUpdates?: boolean;
        updates?: Mail[];
        omittedUpdates: number;
        affectedAgents: string[];
    } | {
        moreUpdates?: boolean;
        updates?: Mail[];
        omittedUpdates?: never;
        affectedAgents?: never;
    };
}
