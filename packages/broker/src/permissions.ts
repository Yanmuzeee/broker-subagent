import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { isWithin } from "./config.js";
import { BrokerError } from "#shared/coordination/errors";
import type { Access, RouteConfig } from "./types.js";

type Sandbox = Exclude<Access, "inherit"> | "danger-full-access";
type Rule = { root: string; access: "read" | "write" };
export interface HostPermissions {
  rules: Rule[];
  sandbox: Sandbox;
  reviewer: "user" | "auto_review";
  cwd: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Only the host's tools/call envelope supplies authority. Never consume model
// arguments, environment strings or the sandbox_mode telemetry label as a grant.
export function hostPermissions(meta: unknown): HostPermissions | undefined {
  if (!record(meta)) return;
  const turn = meta["x-codex-turn-metadata"];
  const state = meta["codex/sandbox-state"];
  const alias = meta["codex/sandbox-state-meta"];
  if (!record(turn) || !record(state) ||
      (alias !== undefined && !isDeepStrictEqual(alias, state)) ||
      typeof meta.threadId !== "string" || !meta.threadId || meta.threadId !== turn.thread_id ||
      typeof turn.turn_id !== "string" || !turn.turn_id ||
      typeof turn.auto_review_enabled !== "boolean" ||
      typeof state.sandboxCwd !== "string") return;
  let cwd: string;
  try {
    cwd = fileURLToPath(state.sandboxCwd);
  } catch {
    return;
  }
  const profile = state.permissionProfile;
  // Recognize only the complete built-in disabled profile. Managed profiles
  // can also be labelled "danger-full-access" while still imposing limits.
  if (isDeepStrictEqual(profile, { type: "disabled" }) &&
      turn.sandbox_mode === "danger-full-access" && turn.sandbox === "none" &&
      !turn.auto_review_enabled) {
    return { sandbox: "danger-full-access", reviewer: "user", cwd, rules: [] };
  }
  if (!record(profile) || profile.type !== "managed" ||
      !record(profile.file_system) || profile.file_system.type !== "restricted" ||
      !Array.isArray(profile.file_system.entries)) return;
  const reviewer = turn.auto_review_enabled ? "auto_review" : "user";
  const rules: Rule[] = [];
  for (const entry of profile.file_system.entries) {
    if (!record(entry) || !record(entry.path) || (entry.access !== "read" && entry.access !== "write")) {
      // A built-in worker sandbox cannot reproduce a custom deny rule.
      return { cwd, reviewer, sandbox: "read-only", rules: [] };
    }
    const target = entry.path;
    let root: string | undefined;
    if (target.type === "path" && typeof target.path === "string" && path.isAbsolute(target.path)) {
      root = target.path;
    } else if (target.type === "special" && record(target.value)) {
      switch (target.value.kind) {
        case "root": root = path.parse(cwd).root; break;
        // Follow Codex FileSystemSpecialPath. On Windows resolving "/tmp"
        // would invent an extra grant on the current drive.
        case "slash_tmp":
          if (process.platform === "win32") continue;
          root = "/tmp";
          break;
        case "tmpdir":
          if (!process.env.TMPDIR || !path.isAbsolute(process.env.TMPDIR)) continue;
          root = process.env.TMPDIR;
          break;
        case "project_roots": {
          const child = target.value.subpath ?? "";
          if (typeof child === "string" && !path.isAbsolute(child) && isWithin(cwd, path.resolve(cwd, child))) {
            root = path.resolve(cwd, child);
          }
          break;
        }
      }
    }
    if (!root) return { cwd, reviewer, sandbox: "read-only", rules: [] };
    rules.push({ root: path.resolve(root), access: entry.access === "write" ? "write" : "read" });
  }
  return { cwd, reviewer, rules, sandbox: turn.sandbox_mode === "workspace-write" ? "workspace-write" : "read-only" };
}

// The target has already been canonicalized. The most specific enclosing rule
// wins, with read taking precedence on ties. Never promote mere readability.
export function hostSandbox(host: HostPermissions, cwd: string): Sandbox {
  if (host.sandbox === "danger-full-access") return host.sandbox;
  let match: Rule | undefined;
  for (const rule of host.rules) {
    if (isWithin(rule.root, cwd) && (!match || rule.root.length > match.root.length ||
        (rule.root === match.root && rule.access === "read"))) match = rule;
  }
  if (!match) throw new BrokerError("workspace_denied", "Codex does not grant a supported workspace profile for this directory");
  if (match.access === "read" || host.sandbox === "read-only") return "read-only";
  // Workspace-write protects its own metadata. A narrower custom read-only
  // boundary inside the target cannot otherwise be expressed by that sandbox.
  if (host.rules.some(rule => rule.access === "read" && isWithin(cwd, rule.root) &&
      ![".git", ".codex", ".agents", ".aws"].includes(path.relative(cwd, rule.root)))) return "read-only";
  return "workspace-write";
}

export function workerPermissions(
  access: Access, route: RouteConfig, host: HostPermissions | undefined, cwd: string,
) {
  // Explicit task limits only narrow the parent's mode. No full access is
  // persisted in runtime metadata or inferred on recovery.
  let sandbox: Sandbox = access === "inherit" ? "read-only" : access;
  if (host) {
    const allowed = hostSandbox(host, cwd);
    if (allowed === "read-only") sandbox = "read-only";
    else if (access === "inherit" && route.maxAccess === "inherit") sandbox = allowed;
  }
  const inherit = route.maxAccess === "inherit";
  if (route.maxAccess === "read-only" || (inherit && !host)) sandbox = "read-only";
  return {
    sandbox,
    approvalPolicy: host?.sandbox === "danger-full-access" ? "never" : "on-request",
    approvalsReviewer: host?.reviewer ?? (inherit ? "auto_review" : "user"),
  } as const;
}

export type WorkerPermissions = ReturnType<typeof workerPermissions>;

export function turnPermissions({ sandbox, ...approvals }: WorkerPermissions) {
  const sandboxPolicy = sandbox === "danger-full-access" ? { type: "dangerFullAccess" }
    : sandbox === "workspace-write"
      ? { type: "workspaceWrite", writableRoots: [], networkAccess: false,
          excludeTmpdirEnvVar: false, excludeSlashTmp: false }
      : { type: "readOnly", networkAccess: false };
  return { ...approvals, sandboxPolicy };
}
