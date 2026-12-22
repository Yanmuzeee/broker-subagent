import path from "node:path";
import type { CommandAction } from "../vendor/codex/v2/CommandAction.js";
import type { FileUpdateChange } from "../vendor/codex/v2/FileUpdateChange.js";
import type { TurnPlanUpdatedNotification } from "../vendor/codex/v2/TurnPlanUpdatedNotification.js";
import type { AgentSnapshot, AgentStage, CheckStage } from "./types.js";

// Use Codex's own command classifier. Unknown commands get only a fixed category,
// never the command, argument, query, output, diff, plan text or reasoning.
type Item = Record<string, unknown>;
type Action = { stage: AgentStage; label: string; check?: CheckStage };
const checks: Record<CheckStage, string> = { type_checking: "Type check", testing: "Test", linting: "Lint" };
function commandKind(command: unknown): Action {
  const fallback: Action = { stage: "executing", label: "Running a command" };
  if (typeof command !== "string") return fallback;
  const cmd = command.trim().replace(/^(?:\S*\/)?(?:ba|z|fi)?sh -l?c (['"])(.*)\1$/s, "$2");
  // A pipeline or compound shell exit status is not a test outcome.
  if (/[;&|<>\n`$]/.test(cmd)) return fallback;
  const run = cmd.replace(/^\S+\//, "");
  const check = /^(?:(?:npx|pnpm exec|bunx) )?(?:tsc|vue-tsc|mypy|pyright|cargo check|(?:npm|pnpm|yarn|bun) (?:run )?type-?check)(?:\s|$)/i.test(run)
    ? "type_checking"
    : /^(?:pytest|python(?:3(?:\.\d+)?)? -m (?:pytest|unittest)|node --test|(?:go|cargo|bun|deno) test|(?:npm|pnpm|yarn) (?:run )?test(?::[\w-]+)?|(?:npx )?(?:vitest|jest))(?:\s|$)/.test(run)
      ? "testing"
      : /^(?:(?:npm|pnpm|yarn|bun) (?:run )?lint|(?:npx )?eslint|ruff check|cargo clippy)(?:\s|$)/.test(run)
        ? "linting" : undefined;
  if (check) return { stage: check, label: check === "testing" ? "Running tests" : check === "linting" ? "Linting" : "Checking types", check };
  if (/^(?:cargo build|go build|make|(?:npm|pnpm|yarn|bun) (?:run )?build)(?:\s|$)/.test(run)) {
    return { stage: "building", label: "Building" };
  }
  if (/^git (?:status|diff|log|show)(?:\s|$)/.test(run)) return { stage: "checking_changes", label: "Checking Git changes" };
  return fallback;
}

function paths(items: string[]) {
  return [...new Set(items)].slice(-2).join(", ");
}

export class TurnProgress {
  readonly #active = new Map<string, Action>();
  readonly #completed = new Set<string>();
  readonly #modified = new Set<string>();
  #reads: string[] = [];
  #searches = 0;
  #commands = 0;
  #plan = "";
  readonly #checks = new Map<string, string>();
  #last = "";
  #note = "";
  #at = 0;
  #lastMilestone = Date.now();

  constructor(private readonly cwd: string) {}

  #path(file: unknown): string | undefined {
    if (typeof file !== "string" || !file || file.length > 4096 || file.includes("://")) return;
    const relative = path.relative(this.cwd, path.resolve(this.cwd, file));
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative) ||
        relative.length > 120 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(relative) ||
        /(?:^|[\\/])(?:\.env(?:\.|$)|\.ssh|\.aws|\.codex|\.git|credentials\.json|id_rsa)|\.(?:pem|key)$/i.test(relative)) return;
    return relative;
  }

  plan(value: unknown) {
    if (!Array.isArray(value) || !value.length) return;
    const steps: TurnPlanUpdatedNotification["plan"] = value;
    const done = steps.filter(s => s?.status === "completed").length;
    const plan = done + "/" + steps.length;
    if (plan === this.#plan) return;
    this.#plan = plan;
    this.#at = Date.now();
    if (done) this.#lastMilestone = this.#at;
    return done > 0;
  }

  // undefined = no visible change, false = refresh the snapshot silently,
  // true = meaningful progress eligible for a coalesced mailbox notification.
  item(item: Item, finished: boolean): boolean | undefined {
    if (finished && item.type === "agentMessage" && item.phase === "commentary" && typeof item.text === "string") {
      const note = item.text.trim();
      if (!note || this.#note === note) return;
      this.#note = note;
      this.#lastMilestone = this.#at = Date.now();
      return true;
    }
    if (typeof item.id !== "string" || !item.id || this.#completed.has(item.id)) return;
    let action: Action;
    let announce = false;
    const ok = finished && item.status === "completed";
    if (item.type === "fileChange") {
      const changes: FileUpdateChange[] = Array.isArray(item.changes) ? item.changes : [];
      const files = changes.flatMap(c => [c?.path, c?.kind?.type === "update" ? c.kind.move_path : null])
        .map(p => this.#path(p)).filter((p): p is string => !!p);
      action = { stage: "editing", label: "Editing " + (files.length ? paths(files) : "files") };
      if (ok) {
        announce = this.#modified.size === 0;
        for (const file of files) if (this.#modified.size < 1000) this.#modified.add(file);
      }
    } else if (item.type === "commandExecution") {
      const actions: CommandAction[] = Array.isArray(item.commandActions) ? item.commandActions : [];
      const reads = actions.flatMap(a => a?.type === "read" ? [this.#path(a.path)] : [])
        .filter((p): p is string => !!p);
      const searches = actions.filter(a => a?.type === "search").length;
      if (actions.length && actions.every(a => ["read", "listFiles", "search"].includes(a?.type))) {
        action = { stage: "exploring", label: reads.length ? "Reading " + paths(reads)
          : searches ? "Searching the workspace" : actions.some(a => a.type === "read") ? "Reading files" : "Listing files" };
        if (ok) {
          this.#reads = [...new Set([...this.#reads, ...reads])].slice(-2);
          this.#searches += searches;
        }
      } else {
        action = commandKind(item.command);
      }
      if (finished) {
        this.#commands++;
        if (action.check) {
          const result = checks[action.check] + " command " + (typeof item.exitCode === "number" && Number.isInteger(item.exitCode)
            ? "exited with code " + item.exitCode : item.status === "declined" ? "declined" : ok ? "completed" : "failed");
          announce = this.#checks.get(action.check) !== result;
          this.#checks.set(action.check, result);
        }
      }
    } else if (item.type === "mcpToolCall" || item.type === "webSearch") {
      action = item.type === "webSearch" ? { stage: "searching", label: "Searching the web" } : { stage: "executing", label: "Calling a tool" };
    } else return;

    this.#at = Date.now();
    if (!finished) {
      this.#active.set(item.id, action);
      return false;
    }
    this.#active.delete(item.id);
    this.#completed.add(item.id);
    if (this.#completed.size > 256) this.#completed.delete(this.#completed.values().next().value!);
    const operation = item.type === "fileChange" ? "Edit" : item.type === "webSearch" ? "Web search"
      : item.type === "mcpToolCall" ? "Tool call" : action.stage === "building" ? "Build" : "Command";
    this.#last = action.check || (ok && (action.stage === "editing" || action.stage === "exploring"))
      ? "" : operation + (ok || item.type === "webSearch" ? " completed" :
      item.status === "declined" ? " declined" : " failed");
    // Long exploration can be silent even as tools complete. Never manufacture
    // a heartbeat during a quiet stream, reasoning or an outstanding approval.
    if (this.#at - this.#lastMilestone >= 180_000) announce = true;
    if (announce) this.#lastMilestone = this.#at;
    return announce;
  }

  snapshot(active: boolean): Pick<AgentSnapshot, "progress" | "progressAt" | "stage" | "observation"> {
    if (!this.#at) return {};
    const current = active ? [...this.#active.values()].at(-1) : undefined;
    const progress = [
      this.#note, current?.label,
      this.#plan && "Plan " + this.#plan, this.#reads.length && "Read " + paths(this.#reads),
      this.#searches && this.#searches + (this.#searches === 1 ? " search" : " searches"),
      this.#modified.size && "Edited " + this.#modified.size + (this.#modified.size === 1 ? " file (" : " files (") + paths([...this.#modified]) + ")",
      this.#commands && this.#commands + (this.#commands === 1 ? " command" : " commands"), ...this.#checks.values(), this.#last,
    ].filter(Boolean).join(" · ");
    return { progress, progressAt: this.#at, ...(current ? { stage: current.stage } : {}),
      observation: { files: [...this.#modified].slice(-32), checks: [...this.#checks.values()],
        commands: this.#commands, searches: this.#searches, reads: this.#reads, ...(this.#plan ? {plan:this.#plan} : {}) } };
  }
}
