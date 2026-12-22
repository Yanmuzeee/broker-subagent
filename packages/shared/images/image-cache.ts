import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { imageFields } from "./image-fields.js";

export interface ImageCacheView {
  status: "off" | "bypassed" | "unknown" | "supported" | "cooldown";
  hits: number;
  savedBytes: number;
  retries: number;
}

export const CACHE_HEADER = "x-xinlab-image-cache";
const TTL = 25 * 60_000;
const COOLDOWN = 15 * 60_000;
const MAX_DIGESTS = 4096;
const MAX_IMAGES = 512;

interface Reply {
  statusCode?: number | undefined;
  headers: IncomingHttpHeaders;
  destroy(): unknown;
}

interface Upload {
  body: Buffer;
  all: Set<string>;
  originals: Set<string>;
}

function counter(value: string | string[] | undefined): number {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return 0;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : 0;
}

// Only reserialize a hit. Preserve number literals, including IDs above 2^53.
// Node 22 supports parse source context and rawJSON before our target TS lib.
function parsePayload(bytes: Buffer): unknown {
  const { rawJSON } = JSON as JSON & { rawJSON: (source: string) => unknown };
  return JSON.parse(bytes.toString("utf8"), (_key, value: unknown, context?: {source?: string}) =>
    typeof value === "number" && context?.source ? rawJSON(context.source) : value);
}

// One credential scope. No payloads or image strings survive the HTTP handshake.
export class ImageCache {
  readonly #expires = new Map<string, number>();
  #supportedUntil = 0;
  #cooldownUntil = 0;
  #epoch = 0;
  #hits = 0;
  #savedBytes = 0;
  #retries = 0;

  constructor(private readonly now: () => number = Date.now) {}

  get status(): ImageCacheView["status"] {
    const at = this.now();
    if (this.#cooldownUntil > at) return "cooldown";
    return this.#supportedUntil > at ? "supported" : "unknown";
  }

  view(): ImageCacheView {
    return { status: this.status, hits: this.#hits, savedBytes: this.#savedBytes, retries: this.#retries };
  }

  #prepare(full: Buffer): Upload | undefined {
    const status = this.status;
    if (status === "cooldown" || (!full.includes(";base64,") && !full.includes('"base64"') &&
        !full.includes("inlineData") && !full.includes("inline_data") && !full.includes("\\u")) ||
        !isUtf8(full)) return;
    const parsed = parsePayload(full);
    const fields = imageFields(parsed);
    if (!fields.length || fields.length > MAX_IMAGES) return;
    const all = new Set<string>();
    const originals = new Set<string>();
    const at = this.now();
    for (const [digest, deadline] of this.#expires) {
      if (deadline > at) break;
      this.#expires.delete(digest);
    }
    let changed = false;
    for (const {object, key, prefix, base64} of fields) {
      const digest = createHash("sha256").update(base64, "ascii").digest("hex");
      all.add(digest);
      if (status === "supported" && (originals.has(digest) || (this.#expires.get(digest) ?? 0) > at)) {
        object[key] = prefix + "@sha256:" + digest;
        changed = true;
      } else {
        originals.add(digest);
      }
    }
    return {body: changed ? Buffer.from(JSON.stringify(parsed)) : full, all, originals};
  }

  #invalidate(): void {
    // A late success from an older in-flight request must not undo a downgrade.
    this.#epoch++;
    this.#supportedUntil = 0;
    this.#expires.clear();
  }

  async post<T extends Reply>(full: Buffer, send: (bytes: Buffer, v1: boolean) => Promise<T>): Promise<T> {
    let upload: Upload | undefined;
    try {
      upload = this.#prepare(full);
    } catch {
      // Unknown JSON shapes or encodings belong to the upstream parser.
    }
    if (!upload) return send(full, false);
    let epoch = this.#epoch;
    let reply: T;
    try {
      reply = await send(upload.body, true);
      if (reply.statusCode === 412 && reply.headers[CACHE_HEADER] === "miss-v1") {
        reply.destroy();
        this.#retries++;
        if (epoch === this.#epoch) this.#invalidate();
        epoch = this.#epoch;
        upload.originals = upload.all;
        reply = await send(full, true);
      }
    } catch (error) {
      if (epoch === this.#epoch) this.#invalidate();
      throw error;
    }
    const code = reply.statusCode ?? 0;
    const ok = code >= 200 && code < 300;
    if (ok && reply.headers[CACHE_HEADER] === "ok-v1") {
      this.#hits += counter(reply.headers["x-xinlab-image-hits"]);
      this.#savedBytes += counter(reply.headers["x-xinlab-image-saved-bytes"]);
      if (epoch === this.#epoch && this.status !== "cooldown") {
        const deadline = this.now() + TTL;
        this.#supportedUntil = deadline;
        for (const digest of upload.originals) {
          this.#expires.delete(digest);
          this.#expires.set(digest, deadline);
          if (this.#expires.size > MAX_DIGESTS) this.#expires.delete(this.#expires.keys().next().value!);
        }
      }
    } else if (epoch === this.#epoch) {
      this.#invalidate();
      if (ok || [400, 403, 415, 422, 431].includes(code)) this.#cooldownUntil = this.now() + COOLDOWN;
    }
    return reply;
  }
}
