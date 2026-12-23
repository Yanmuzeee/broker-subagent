import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CACHE_HEADER, ImageCache } from "#shared/images/image-cache";
export const RELAY_ENV = "BROKER_IMAGE_RELAY_TOKEN";
export const RELAY_HEADER = "x-broker-relay";
const MAX_BUFFERED = 128 * 1024 * 1024;
const MAX_SCOPES = 64;
const IMAGE_PATH = /^\/(?:responses(?:\/(?:compact|input_tokens))?|chat\/completions|messages(?:\/count_tokens)?|models\/[\w.-]+:(?:streamGenerateContent|generateContent|countTokens))$/;
const HOP_HEADERS = ["connection", "proxy-connection", "keep-alive", "transfer-encoding", "upgrade",
    "proxy-authenticate", "proxy-authorization", "te", "trailer", "expect", RELAY_HEADER];
function endToEnd(headers) {
    const result = { ...headers };
    for (const name of [...HOP_HEADERS, ...(headers.connection ?? "").toLowerCase().split(",")]) {
        delete result[name.trim()];
    }
    return result;
}
function identity(route, headers) {
    const names = new Set([
        "authorization", "x-api-key", "api-key", "x-goog-api-key", "cookie",
        "chatgpt-account-id", "openai-organization", "openai-project", "x-account-id",
        ...Object.keys(route.envHttpHeaders).map(name => name.toLowerCase()),
    ]);
    const values = [...names].sort().map(name => [name, headers[name]]);
    return createHash("sha256").update(JSON.stringify([route.baseUrl, values])).digest("hex");
}
function eligible(route, environment) {
    const url = new URL(route.baseUrl);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (/(^|\.)(openai\.com|chatgpt\.com|openai\.us)$/.test(host) ||
        /openai\.azure\.|cognitiveservices\.azure\.|aoai\.azure\.|azure-api\.|azurefd\.|windows\.net\/openai/i.test(route.baseUrl) ||
        url.search || url.hash || url.username || url.password)
        return false;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(host)))
        return false;
    if ([route.envKey, ...Object.values(route.envHttpHeaders)].some(key => (process.platform === "win32" ? key?.toUpperCase() : key) === RELAY_ENV) ||
        Object.keys(route.envHttpHeaders).some(k => [CACHE_HEADER, RELAY_HEADER].includes(k.toLowerCase())))
        return false;
    // Preserve the native client's network path when Node cannot match its proxy or CA settings.
    if (url.protocol === "https:" && (environment.SSL_CERT_FILE || environment.SSL_CERT_DIR))
        return false;
    const proxy = url.protocol === "https:" ? environment.https_proxy || environment.HTTPS_PROXY :
        environment.http_proxy || environment.HTTP_PROXY;
    if (!proxy || (environment.no_proxy || environment.NO_PROXY || "").split(",").some(value => value.trim() === host || value.trim() === "*"))
        return true;
    const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
    return /^https?:\/\//i.test(proxy) && (major > 24 || major === 24 && minor >= 5 || major === 22 && minor >= 21);
}
// One private listener per Broker, with a separate capability for each fixed
// upstream. Never build an upstream origin from a client path or Host header.
export class ImageRelay {
    environment;
    routes;
    #targets = new Map();
    #tokens = new Map();
    #caches = new Map();
    #bypassed = new Set();
    #server = http.createServer((req, res) => {
        void this.#handle(req, res).catch(() => res.destroy());
    });
    #listening;
    #closed = false;
    #buffered = 0;
    constructor(environment, routes) {
        this.environment = environment;
        this.routes = routes;
    }
    view(route) {
        const status = route.imageCache === "off" ? "off" :
            this.#bypassed.has(route.id) || !eligible(route, this.environment) ? "bypassed" : "unknown";
        return this.#targets.get(route.id)?.last?.view() ?? { status, hits: 0, savedBytes: 0, retries: 0 };
    }
    async #listen() {
        this.#server.listen(0, "127.0.0.1");
        await once(this.#server, "listening");
        this.#server.unref();
        const address = this.#server.address();
        if (!address || typeof address === "string")
            throw new Error("No loopback port");
        return `http://127.0.0.1:${address.port}`;
    }
    async bind(runtime) {
        // A resumed runtime can predate the current opt-out. Use live route settings.
        const route = this.routes.find(item => item.id === runtime.id);
        if (!route || route.baseUrl !== runtime.baseUrl || route.envKey !== runtime.envKey ||
            JSON.stringify(route.envHttpHeaders) !== JSON.stringify(runtime.envHttpHeaders) ||
            route.imageCache === "off" || !eligible(route, this.environment) || this.#closed)
            return;
        try {
            const baseUrl = await (this.#listening ??= this.#listen());
            if (this.#closed)
                return;
            let target = this.#targets.get(route.id);
            if (!target) {
                const client = route.baseUrl.startsWith("https:") ? https : http;
                const { http_proxy, https_proxy, no_proxy, HTTP_PROXY, HTTPS_PROXY, NO_PROXY } = this.environment;
                const agent = new client.Agent({
                    keepAlive: true,
                    proxyEnv: { http_proxy, https_proxy, no_proxy, HTTP_PROXY, HTTPS_PROXY, NO_PROXY },
                });
                target = { route, token: randomBytes(32).toString("hex"), agent };
                this.#targets.set(route.id, target);
                this.#tokens.set(target.token, target);
            }
            return { baseUrl, token: target.token };
        }
        catch {
            this.#bypassed.add(route.id);
            return;
        }
    }
    #cache(target, headers) {
        const scope = identity(target.route, headers);
        let cache = this.#caches.get(scope);
        if (!cache) {
            cache = new ImageCache();
            this.#caches.set(scope, cache);
            if (this.#caches.size > MAX_SCOPES)
                this.#caches.delete(this.#caches.keys().next().value);
        }
        target.last = cache;
        return cache;
    }
    async #handle(req, res) {
        const token = req.headers[RELAY_HEADER];
        const target = typeof token === "string" ? this.#tokens.get(token) : undefined;
        const suffix = req.url ?? "";
        const path = suffix.split("?", 1)[0];
        if (!target || !["GET", "POST"].includes(req.method ?? "") ||
            !/^\/[\w.:~/-]+$/.test(path) || path.includes("//") || path.split("/").some(p => p === ".." || p === ".")) {
            res.writeHead(403, { connection: "close" }).end();
            return;
        }
        const url = new URL(target.route.baseUrl.replace(/\/+$/, "") + suffix);
        const headers = endToEnd(req.headers);
        delete headers.host;
        delete headers[CACHE_HEADER];
        const controller = new AbortController();
        res.once("close", () => controller.abort());
        const send = (body, v1) => new Promise((resolve, reject) => {
            const outgoing = { ...headers };
            if (v1)
                outgoing[CACHE_HEADER] = "v1";
            if (Buffer.isBuffer(body))
                outgoing["content-length"] = String(body.length);
            const client = url.protocol === "https:" ? https : http;
            const upstream = client.request(url, {
                method: req.method, headers: outgoing, agent: target.agent, signal: controller.signal,
            }, resolve);
            upstream.on("error", reject);
            if (Buffer.isBuffer(body))
                upstream.end(body);
            else {
                body.on("error", error => upstream.destroy(error));
                body.pipe(upstream);
            }
        });
        const reply = await this.#forward(req, path, target, headers, send);
        const responseHeaders = endToEnd(reply.headers);
        // Neither this hop nor the downstream HTTP client may follow a redirect
        // carrying a private reference, route credential or relay capability.
        if ((reply.statusCode ?? 0) >= 300 && (reply.statusCode ?? 0) < 400)
            delete responseHeaders.location;
        res.writeHead(reply.statusCode ?? 502, responseHeaders);
        res.flushHeaders();
        await pipeline(reply, res);
    }
    async #forward(req, path, target, headers, send) {
        const length = Number(headers["content-length"] ?? MAX_BUFFERED);
        if (req.method !== "POST" || !IMAGE_PATH.test(path) || !/^application\/json(?:\s*;|$)/i.test(headers["content-type"] ?? "") ||
            (headers["content-encoding"] ?? "identity") !== "identity" || headers["content-md5"] || headers.digest ||
            !Number.isSafeInteger(length) || length <= 0 || length + this.#buffered > MAX_BUFFERED)
            return send(req, false);
        const cache = this.#cache(target, headers);
        if (cache.status === "cooldown")
            return send(req, false);
        // Keep the original through response headers only. Bypass optimization
        // on large or overlapping uploads without imposing a new provider limit.
        this.#buffered += length;
        try {
            const chunks = [];
            let size = 0;
            for await (const chunk of req.iterator({ destroyOnReturn: false })) {
                size += chunk.length;
                chunks.push(chunk);
                if (size > length) {
                    const stream = Readable.from((async function* () { yield* chunks; yield* req; })());
                    return await send(stream, false);
                }
            }
            return await cache.post(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size), send);
        }
        finally {
            this.#buffered -= length;
        }
    }
    async close() {
        this.#closed = true;
        await this.#listening?.catch(() => undefined);
        this.#server.close();
        this.#server.closeAllConnections();
        for (const target of this.#targets.values())
            target.agent.destroy();
        this.#tokens.clear();
        this.#targets.clear();
        this.#caches.clear();
    }
}
