import { BrokerError } from "./errors.js";

export const MAX_BATCH_SIZE = 12;

export interface Assignment {
  task: unknown;
  access?: unknown;
  reasoningEffort?: unknown;
}

export function scrub(text: string, known: readonly string[] = [], limit = 4000): string {
  let s = text;
  for (const secret of known) if (secret) s = s.replaceAll(secret, "[redacted]");
  s = s.replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gi, "[redacted]")
    .replace(/(\b[\w+.-]{1,24}:\/\/)[^/\s@]+@/g, "$1[redacted]@")
    .replace(/\b(?:Bearer\s+[^\s,;]+|Basic\s+[a-z0-9+/]{12,}={0,2})/gi, "[redacted]")
    .replace(/\b(?:sk-[\w-]{10,}|gh[pousr]_\w{16,}|github_pat_\w{16,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{10,}\.[\w-]+\.[\w-]+)/g, "[redacted]")
    .replace(/((?:\b[\w-]{0,64}(?:api[_-]?key|token|password|passwd|secret|authorization|cookie)|密钥|密码|口令)["']?\s*[:=：]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\n,;]+)/gi, "$1[redacted]");
  return s.length <= limit ? s : s.slice(0, limit) + "…";
}

function invalid(reason: string): never { throw new BrokerError("invalid_input", reason); }

export const ROLES = {
  explorer: "Map entry points, data flow and constraints. Cite paths and callers. Do not edit.",
  implementer: "Implement the agreed contract with a focused patch. Preserve existing edits. Verify error paths.",
  reviewer: "Independently challenge the diff and its assumptions. Rank reproducible defects by impact with file and line references. Do not edit.",
  tester: "Exercise the contract, regressions and failure cases. Distinguish observed outcomes from missing coverage. Never weaken assertions.",
  debugger: "Reproduce first. Isolate the cause with a discriminating check. Change only what the evidence supports.",
  researcher: "Verify current facts against primary sources when available. Separate observations from assumptions and cite sources. Do not edit.",
};
export type Role = keyof typeof ROLES;
export type Outcome = "ready" | "blocked" | "partial" | "review" | "failed" | "interrupted";
export const OUTCOMES: Outcome[] = ["ready", "blocked", "partial", "review", "failed", "interrupted"];

function roleFor(role: unknown, name: string, task: string, writes: boolean): Role {
  if (role !== undefined) {
    if (typeof role !== "string" || !Object.hasOwn(ROLES, role)) invalid("Unknown worker role");
    return role as Role;
  }
  const hint = name + " " + task.slice(0, 150);
  if (/^\S*(?:debug|diagnos)|^\S+ (?:debug|diagnos|排查|定位)/i.test(hint)) return "debugger";
  if (/^(?:tests?|qa|tester)(?:\b|_)|^\S+ (?:test\b|verify\b|测试|验证)/i.test(hint)) return "tester";
  if (!writes) {
    if (/^(?:review|audit)|^\S+ (?:review|audit|审查|审计)/i.test(hint)) return "reviewer";
    if (/^research|^\S+ (?:research|调研)/i.test(hint)) return "researcher";
    if (/^explor|^\S+ (?:explore|inspect|trace|探索|梳理)/i.test(hint)) return "explorer";
  }
  return "implementer";
}

export interface Work extends Assignment {
  role: Role;
  requireReview: boolean;
  keepBackground: boolean;
  scope: string;
  task: string;
  name: string;
  named: boolean;
  dependsOn: string[];
  owns: string[];
  reuse: boolean;
}

function strings(value: unknown, max: number, len: number): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max ||
      !value.every(v => typeof v === "string" && v.trim() && v.length <= len)) invalid("Invalid dependency or file list");
  return [...new Set(value)];
}

export function overlaps(left: string[], right: string[]): boolean {
  return left.some(a => right.some(b => a === b || a.startsWith(b + "/") || b.startsWith(a + "/")));
}

export function parseWork(items: unknown): Work[] {
  if (!Array.isArray(items) || !items.length || items.length > MAX_BATCH_SIZE) invalid("Supply 1 to 12 assignments");
  const names = new Set<string>();
  const work = items.map((value, index): Work => {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some(k => !["name", "task", "access", "reasoningEffort", "dependsOn", "owns", "reuse", "role", "requireReview", "keepBackground"].includes(k)) ||
        typeof value.task !== "string" || !value.task.trim() || value.task.length > 100_000) invalid("Invalid team assignment");
    const name = value.name === undefined ? "worker" + (index + 1) : value.name;
    if (typeof name !== "string" || !/^[A-Za-z][\w-]{0,47}$/.test(name) || name === "parent" || names.has(name)) {
      invalid("Use unique short names, reserving parent");
    }
    names.add(name);
    if (value.reuse !== undefined && typeof value.reuse !== "boolean") invalid("reuse must be boolean");
    const owns = strings(value.owns, 32, 300);
    if (owns.some(file => /[\\:*?\x00-\x1f]/.test(file) || file.split("/").some(part => ["", ".", ".."].includes(part)))) {
      invalid("owns must be canonical workspace-relative paths");
    }
    if ([value.requireReview,value.keepBackground].some(v=>v!==undefined && typeof v!=="boolean")) invalid("Expected boolean worker options");
    const role = roleFor(value.role, name, value.task, !!owns.length || value.access === "workspace-write");
    const observe = ["explorer","reviewer","researcher"].includes(role);
    if (observe && (owns.length || value.access === "workspace-write")) invalid("Read-only roles cannot own writes");
    return { name, named: value.name !== undefined, owns, task: value.task, role,
      requireReview: value.requireReview === true, keepBackground: value.keepBackground === true, scope: "",
      dependsOn: strings(value.dependsOn, MAX_BATCH_SIZE - 1, 48), reuse: value.reuse !== false,
      access: observe ? "read-only" : value.access, reasoningEffort: value.reasoningEffort };
  });
  const ready = new Set<string>();
  for (let i = 0; i < work.length; i++) {
    for (const w of work) if (w.dependsOn.every(n => ready.has(n))) ready.add(w.name);
  }
  if (ready.size !== work.length) invalid("Unknown or cyclic dependencies");
  return work;
}
