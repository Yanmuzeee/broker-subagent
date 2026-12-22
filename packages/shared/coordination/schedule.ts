import path from "node:path";
import { overlaps, type Outcome, type Work } from "./handoff.js";

// Structural contract for any host. The host must authorize each actual
// launch and continuation. A scheduling decision is never a permission.
interface Job<T> {
  spec: Pick<Work,"name" | "dependsOn" | "owns">;
  state: "queued" | "opening" | "active" | "done";
  outcome?: Outcome;
  view?: { status: string };
  resume?: boolean;
  prepared: { cwd: string };
  batch: T[];
  accepted?: Set<T>;
}

export function prereqs<T extends Job<T>>(job: T): T[] {
  const required = job.batch.filter(x => job.spec.dependsOn.includes(x.spec.name));
  if (!job.accepted?.size) return required;
  // An approval binds one dependency edge to one result. Revising the
  // predecessor for another edge must not silently replace that handoff.
  const accepted = [...job.accepted];
  return required.map(x=>accepted.find(a=>a.spec.name===x.spec.name) ?? x);
}

export function held<T extends Job<T>>(job: T): boolean {
  return job.state === "done" && ["blocked","review","partial"].includes(job.outcome ?? "");
}
export function waitingFor<T extends Job<T>>(job: T): T[] {
  return prereqs(job).filter(p => p.state !== "done" || (held(p) && !job.accepted?.has(p)));
}

export function conflicts<T extends Job<T>>(left: T, right: T) {
  const absolute = (job: T) => job.spec.owns.map(file => path.resolve(job.prepared.cwd, file).split(path.sep).join("/"));
  return overlaps(absolute(left), absolute(right));
}


export function schedule<T extends Job<T>>(job: T, jobs: Iterable<T>, slots: number): "failed" | "wait" | "start" {
  if (job.state !== "queued") return "wait";
  const deps = prereqs(job);
  if (deps.some(p => p.state === "done" && p.view?.status !== "completed")) return "failed";
  if (slots <= 0 || waitingFor(job).length) return "wait";
  if (job.spec.owns.length) {
    for (const peer of jobs) {
      if (peer !== job && (peer.state === "active" || peer.state === "opening" || peer.resume) &&
          conflicts(peer, job)) return "wait";
    }
  }
  return "start";
}
