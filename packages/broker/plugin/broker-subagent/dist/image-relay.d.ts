import { type ImageCacheView } from "#shared/images/image-cache";
import type { RouteConfig } from "./types.js";
export declare const RELAY_ENV = "BROKER_IMAGE_RELAY_TOKEN";
export declare const RELAY_HEADER = "x-broker-relay";
interface Binding {
    baseUrl: string;
    token: string;
}
export declare class ImageRelay {
    #private;
    private readonly environment;
    private readonly routes;
    constructor(environment: NodeJS.ProcessEnv, routes: RouteConfig[]);
    view(route: RouteConfig): ImageCacheView;
    bind(runtime: RouteConfig): Promise<Binding | undefined>;
    close(): Promise<void>;
}
export {};
