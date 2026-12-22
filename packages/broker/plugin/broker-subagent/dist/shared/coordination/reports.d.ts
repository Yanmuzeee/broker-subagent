export declare function prefix(text: string, limit: number): string;
export declare const INLINE = 1500;
export declare function reportPage(text: string): string;
export declare class Reports {
    #private;
    save(agentId: string, kind: string, text: string, assignment?: string): string;
    accepted(id: string): void;
    wasAccepted(id: string): boolean;
    pending(limit?: number): {
        expiredReports?: number;
        pendingReports?: {
            reportId: string;
            agentId: string;
            kind: string;
            offset: number;
            totalChars: number;
        }[];
        pendingReportCount?: number;
    };
    readCompletely(id: string): boolean;
    needsRead(id: string): boolean;
    pendingFor(agentId: string): string | undefined;
    read(id: unknown, start: unknown): {
        expiredReports?: number;
        pendingReports?: {
            reportId: string;
            agentId: string;
            kind: string;
            offset: number;
            totalChars: number;
        }[];
        pendingReportCount?: number;
        done: boolean;
    } | {
        expiredReports?: number;
        pendingReports?: {
            reportId: string;
            agentId: string;
            kind: string;
            offset: number;
            totalChars: number;
        }[];
        pendingReportCount?: number;
        nextOffset?: number;
        reportId: string;
        agentId: string;
        kind: string;
        offset: number;
        totalChars: number;
        text: string;
        done: boolean;
    };
}
