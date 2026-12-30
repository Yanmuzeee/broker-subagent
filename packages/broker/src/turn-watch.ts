import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { openTurnChannel, type ParentChannel } from "./parent.js";

type Status = "inProgress" | "failed" | "interrupted" | "completed";
const isStatus = (v:unknown): v is Status =>
  v === "inProgress" || v === "failed" || v === "interrupted" || v === "completed";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// CLI and Windows need no extra daemon. Use only the exact indexed status,
// never infer failure from a quiet log, a transient stream error or another turn.
async function historyStatus(thread:string, turn:string):Promise<Status | undefined> {
  const home = process.env.CODEX_HOME || path.join(homedir(), ".codex");
  if (!path.isAbsolute(home)) return;
  const file = path.join(home, "thread_history_1.sqlite");
  try {
    const info = await lstat(file);
    if (!info.isFile() || (process.getuid && info.uid !== process.getuid())) return;
    const {DatabaseSync} = await import("node:sqlite");
    const db = new DatabaseSync(file, { readOnly:true });
    try {
      const row = db.prepare("SELECT status FROM thread_turns WHERE thread_id = ? AND turn_id = ?").get(thread, turn);
      if (isStatus(row?.status)) return row.status;
    } finally { db.close(); }
  } catch { /* Missing, busy and incompatible histories are not terminal states. */ }
}

export class TurnSource {
  #channel: ParentChannel | undefined;
  #live = false;
  #closed = false;
  #retryAt = 0;
  constructor(readonly thread:string, readonly turn:string, readonly connect = openTurnChannel) {}

  async read():Promise<Status | undefined> {
    if (this.#closed || !uuid.test(this.thread) || !uuid.test(this.turn)) return;
    try {
      if (!this.#channel && performance.now() >= this.#retryAt) {
        this.#retryAt = performance.now() + 5000;
        this.#channel = await this.connect();
        if (this.#closed) { this.close(); return; }
      }
      if (this.#channel) {
        const {data} = await this.#channel.request("thread/turns/list", {
          threadId:this.thread, limit:4, sortDirection:"desc", itemsView:"notLoaded",
        });
        const match = Array.isArray(data) && data.find(row => row?.id === this.turn);
        // Codex can present an unfinished turn owned by another server as
        // interrupted. Without an end time, trust only the persisted status.
        if (match && isStatus(match.status) && (match.status !== "interrupted" ||
            (Number.isFinite(match.completedAt) && match.completedAt > 0))) {
          this.#live = true;
          return match.status;
        }
      }
    } catch {
      this.#channel?.close();
      this.#channel = undefined;
    }
    const status = await historyStatus(this.thread,this.turn);
    // A stale inProgress row cannot vouch for a live connection we lost.
    return this.#live && status === "inProgress" ? undefined : status;
  }

  close() {
    this.#closed = true;
    this.#channel?.close();
    this.#channel = undefined;
  }
}

// One watch per controller turn, shared by the entire batch and later sends.
// Holds are reversible. A stop is latched in memory on that turn's guards only.
export class TurnWatch {
  #seen = false;
  #holding = false;
  #pending: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #closed = false;
  #stopped = false;
  get stopped() { return this.#stopped; }
  get holding() { return this.#holding; }

  constructor(
    readonly source: Pick<TurnSource,"read"|"close">,
    readonly interested: () => boolean,
    readonly changed: () => void,
    readonly retired: () => void,
  ) {}

  refresh():Promise<void> {
    if (this.#closed) return Promise.resolve();
    return this.#pending ??= this.#poll().finally(() => {
      this.#pending = undefined;
      if (!this.#closed) this.#timer = setTimeout(() => void this.refresh(), 1000).unref();
    });
  }

  async #poll() {
    clearTimeout(this.#timer);
    if (!this.interested()) { this.close(); return; }
    const status = await this.source.read().catch(() => undefined);
    if (this.#closed) return;
    if (!this.interested()) { this.close(); return; }
    const held = this.holding;
    if (status === "inProgress") this.#seen = true;
    // Losing the observer does not prove the controller has stopped.
    this.#holding = this.#seen && status === undefined;
    this.#stopped = status === "failed" || status === "interrupted";
    if (this.#stopped || status === "completed") this.close();
    if (this.#stopped || held !== this.holding) this.changed();
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#timer);
    this.source.close();
    this.retired();
  }
}

export function canObserve(thread:string, turn:string) {
  return uuid.test(thread) && uuid.test(turn);
}
