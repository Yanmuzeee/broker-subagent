import type { IncomingHttpHeaders } from "node:http";
export interface ImageCacheView {
    status: "off" | "bypassed" | "unknown" | "supported" | "cooldown";
    hits: number;
    savedBytes: number;
    retries: number;
}
export declare const CACHE_HEADER = "x-xinlab-image-cache";
interface Reply {
    statusCode?: number | undefined;
    headers: IncomingHttpHeaders;
    destroy(): unknown;
}
export declare class ImageCache {
    #private;
    private readonly now;
    constructor(now?: () => number);
    get status(): ImageCacheView["status"];
    view(): ImageCacheView;
    post<T extends Reply>(full: Buffer, send: (bytes: Buffer, v1: boolean) => Promise<T>): Promise<T>;
}
export {};
