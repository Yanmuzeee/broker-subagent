import { MAX_BATCH_SIZE } from "./types.js";
import type { DispatchGuard } from "./conversation.js";
import type { EventEmitter } from "node:events";

import { hostSandbox, type HostPermissions } from "./permissions.js";
import { RuntimeManager, runtimeIdFor, type WorkerPort } from "./app-server.js";
import {
  loadConfig,
  materializeCredentialEnvironment,
  requireAccess,
  requireRoute,
  resolveWorkspace,
  routeView,
  validateWorkspace,
  WORKER_EFFORTS,
} from "./config.js";
import { BrokerError, errorMessage } from "#shared/coordination/errors";
import { resolveInteraction, type Elicitor } from "./interactions.js";
import type {
  AgentSnapshot,
  BrokerConfig,
  ProcessSpec,
  ReasoningEffort,
  RouteConfig,
  RouteView,
  WaitResult,
} from "./types.js";

interface BrokerOptions {
  configPath?: string;
  environment?: NodeJS.ProcessEnv;
  processOverride?: ProcessSpec;
}

import type { Assignment } from "#shared/coordination/handoff";

export interface Dispatch {
  route?: unknown;
  cwd: unknown;
  clientRoots?: string[];
  check?: DispatchGuard;
  host?: HostPermissions | undefined;
}

function prepareAssignment(route: RouteConfig, input: Assignment) {
  const task = nonEmptyString(input.task, "task");
  const access = requireAccess(route, input.access);
  const effort = input.reasoningEffort;
  if (effort === undefined) return { route, task, access };
  if (!WORKER_EFFORTS.some((value) => value === effort)) {
    throw new BrokerError("invalid_input", "Unsupported worker reasoningEffort");
  }
  return { route: { ...route, reasoningEffort: effort as ReasoningEffort }, task, access };
}

interface WaitTarget {
  runtime: Awaited<ReturnType<RuntimeManager["forAgent"]>>["runtime"];
  threadId: string;
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new BrokerError("invalid_input", `${label} must be a non-empty string`);
  }
  return value;
}

export const MAX_WAIT_MS = 120_000;
export const DEFAULT_WAIT_MS = 25_000;
export const MIN_WAIT_MS = 10_000;

export function waitTimeout(value: unknown): number {
  if (value === undefined) {
    return DEFAULT_WAIT_MS;
  }
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new BrokerError("invalid_input", "timeoutMs must be a non-negative integer");
  }
  if ((value as number) > MAX_WAIT_MS) {
    throw new BrokerError("invalid_input", `timeoutMs must be at most ${MAX_WAIT_MS}`);
  }
  return value as number;
}

// Another process's App Server sends this one no notifications, so a wait on
// a thread owned elsewhere re-reads it on this interval.
export const FOREIGN_POLL_INTERVAL_MS = 500;
const LIST_READ_CONCURRENCY = 8;

function isTerminalStatus(status: AgentSnapshot["status"]): boolean {
  return status !== "running" && status !== "starting";
}

async function waitForRuntimeUpdate(
  runtimes: Array<EventEmitter & { revision: number }>,
  baselines: Map<EventEmitter & { revision: number }, number>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<"update" | "timeout" | "aborted"> {
  if (timeoutMs <= 0) {
    return "timeout";
  }
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const finish = (outcome: "update" | "timeout" | "aborted") => {
      for (const runtime of runtimes) {
        runtime.off("update", onUpdate);
      }
      signal?.removeEventListener("abort", onAbort);
      if (timer) {
        clearTimeout(timer);
      }
      resolve(outcome);
    };
    const onUpdate = () => finish("update");
    const onAbort = () => finish("aborted");
    for (const runtime of runtimes) {
      runtime.once("update", onUpdate);
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    if (runtimes.some((runtime) => runtime.revision !== baselines.get(runtime))) {
      finish("update");
      return;
    }
    timer = setTimeout(() => finish("timeout"), timeoutMs);
    timer.unref();
  });
}

export class Broker {
  readonly config: BrokerConfig;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #runtimes: RuntimeManager;

  private constructor(config: BrokerConfig, options: BrokerOptions) {
    this.config = config;
    this.#environment = options.environment ?? process.env;
    this.#runtimes = new RuntimeManager(
      config.dataDir,
      config.codexBin,
      this.#environment,
      options.processOverride,
      config.maxConcurrentAgents,
      config.routes,
    );
  }

  static async create(options: BrokerOptions = {}): Promise<Broker> {
    const environment = materializeCredentialEnvironment(
      options.environment ?? process.env,
    );
    const config = await loadConfig(options.configPath, environment);
    return new Broker(config, { ...options, environment });
  }

  routes(): RouteView[] {
    return this.config.routes.map((route) => ({
      ...routeView(route, this.config, this.#environment),
      imageCache: this.#runtimes.images.view(route),
    }));
  }

  async prepare(input: Dispatch, assignments: Assignment[]) {
    const routeId = nonEmptyString(input.route === undefined ? this.config.defaultRoute : input.route, "route");
    const cwdInput = nonEmptyString(input.cwd, "cwd");
    const route = requireRoute(this.config, routeId);
    const view = routeView(route, this.config, this.#environment);
    if (!view.available) {
      throw new BrokerError(
        "credential_missing",
        `Route ${route.id} is missing environment variables: ${view.missingEnvironment.join(", ")}`,
      );
    }
    const jobs = assignments.map((item) => prepareAssignment(route, item));
    const cwd = input.host
      ? await resolveWorkspace(cwdInput)
      : await validateWorkspace(cwdInput, this.config.workspaceRoots, input.clientRoots ?? []);
    if (input.host) hostSandbox(input.host, cwd);
    return jobs.map(({ route, access, task }) => ({
      cwd, route, access, task, runtimeId: runtimeIdFor(route, access),
      start: async (text = task, port?: WorkerPort) => {
        const runtime = await this.#runtimes.forRoute(route, access);
        return runtime.startAgent(text, cwd, input.host, port, input.check);
      },
    }));
  }

  async spawnAgent(input: Dispatch & Assignment): Promise<AgentSnapshot> {
    const jobs = await this.prepare(input, [input]);
    return jobs[0]!.start();
  }

  async spawnBatch(input: Dispatch & { tasks: unknown }) {
    if (!Array.isArray(input.tasks) || input.tasks.length < 1 || input.tasks.length > MAX_BATCH_SIZE) {
      throw new BrokerError("invalid_input", "Supply 1 to 12 assignments");
    }
    const assignments = input.tasks.map((item: unknown) => {
      if (!item || typeof item !== "object" || !("task" in item) ||
          Object.keys(item).some((key) => !["task", "access", "reasoningEffort"].includes(key))) {
        throw new BrokerError("invalid_input", "Each assignment needs a task and optional access or reasoningEffort");
      }
      return item;
    });
    // Validate all jobs and the shared workspace before starting any worker.
    const jobs = await this.prepare(input, assignments);
    const results = await Promise.allSettled(jobs.map((job) => job.start()));
    return {
      agents: results.map((result) => {
        if (result.status === "fulfilled") return result.value;
        const error = result.reason;
        return {
          status: "failed",
          code: error instanceof BrokerError ? error.code : "broker_error",
          error: errorMessage(error),
        };
      }),
    };
  }

  async prepareResume(agentId: string, dispatch: Dispatch) {
    const { runtime } = await this.#runtimes.forAgent(agentId);
    const [prepared] = await this.prepare({ ...dispatch, route: runtime.route.id }, [{
      // Recompute with the current config and host. No saved task or authority is replayed.
      task: "Explicit continuation",
      ...(runtime.access === "inherit" ? {} : { access: runtime.access }),
      reasoningEffort: runtime.route.reasoningEffort,
    }]);
    if (!prepared || prepared.runtimeId !== runtime.runtimeId || prepared.cwd !== dispatch.cwd) {
      throw new BrokerError("route_mismatch", "Worker workspace or route changed. Start a new assignment.");
    }
    return prepared;
  }

  async send(agentIdInput: unknown, messageInput: unknown, host?: HostPermissions, port?: WorkerPort, check?: DispatchGuard, urgent = false): Promise<AgentSnapshot> {
    const agentId = nonEmptyString(agentIdInput, "agentId");
    const message = nonEmptyString(messageInput, "message");
    const { runtime, threadId } = await this.#runtimes.forAgent(agentId);
    const route = requireRoute(this.config, runtime.route.id);
    const current = runtime.route.reasoningEffort
      ? { ...route, reasoningEffort: runtime.route.reasoningEffort } : route;
    if (runtimeIdFor(current, runtime.access) !== runtime.runtimeId) {
      throw new BrokerError("route_mismatch", "The worker's original provider or model configuration changed");
    }
    return runtime.send(threadId, message, host, route, port, check, urgent);
  }

  get freeSlots(): number {
    return this.#runtimes.freeSlots;
  }

  async interruptAgent(agentIdInput: unknown): Promise<{
    previousStatus: AgentSnapshot["status"];
    agent: AgentSnapshot;
    providerMayContinue: boolean;
  }> {
    const agentId = nonEmptyString(agentIdInput, "agentId");
    const { runtime, threadId } = await this.#runtimes.forAgent(agentId);
    let interaction = runtime.takeInteraction(threadId);
    while (interaction) {
      await resolveInteraction(interaction);
      interaction = runtime.takeInteraction(threadId);
    }
    const result = await runtime.interrupt(threadId);
    return {
      ...result,
      providerMayContinue: result.previousStatus === "running",
    };
  }

  async waitAgents(
    agentIdsInput: unknown,
    timeoutInput: unknown,
    options: { elicit?: Elicitor; signal?: AbortSignal; waitForAll?: boolean; liveOwners?: Set<string> } = {},
  ): Promise<WaitResult> {
    if (
      !Array.isArray(agentIdsInput) ||
      agentIdsInput.length < 1 ||
      agentIdsInput.length > MAX_BATCH_SIZE ||
      !agentIdsInput.every((id) => typeof id === "string" && id.trim() !== "")
    ) {
      throw new BrokerError("invalid_input", "agentIds must contain one to twelve ids");
    }
    const agentIds = [...new Set(agentIdsInput as string[])];
    const timeoutMs = waitTimeout(timeoutInput);
    const targets: WaitTarget[] = await Promise.all(
      agentIds.map(async (agentId) => this.#runtimes.forAgent(agentId)),
    );
    const deadline = Date.now() + timeoutMs;
    const liveOwners = options.liveOwners ?? new Set<string>();

    while (true) {
      let handledInteraction = false;
      for (const target of targets) {
        let interaction = target.runtime.takeInteraction(target.threadId);
        while (interaction) {
          handledInteraction = true;
          await resolveInteraction(interaction, options.elicit);
          interaction = target.runtime.takeInteraction(target.threadId);
        }
      }

      const runtimes = [...new Set(targets.map((target) => target.runtime))];
      const baselines = new Map(runtimes.map((runtime) => [runtime, runtime.revision]));
      const agents = await Promise.all(
        targets.map((target) => target.runtime.snapshotFor(target.threadId, liveOwners, !!options.liveOwners)),
      );
      const finished = agents.filter((agent) => isTerminalStatus(agent.status)).length;
      if (options.waitForAll ? finished === agents.length : finished > 0) {
        return { timedOut: false, agents };
      }
      if (options.signal?.aborted) {
        throw new BrokerError("wait_cancelled", "wait_agent was cancelled");
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return { timedOut: true, agents };
      }
      if (handledInteraction) {
        continue;
      }
      const hasForeignTarget = targets.some(
        (target) => !target.runtime.isAgentOwned(target.threadId),
      );
      const waitMs = hasForeignTarget
        ? Math.min(remaining, FOREIGN_POLL_INTERVAL_MS)
        : remaining;
      const outcome = await waitForRuntimeUpdate(
        runtimes,
        baselines,
        waitMs,
        options.signal,
      );
      if (outcome === "aborted") {
        throw new BrokerError("wait_cancelled", "wait_agent was cancelled");
      }
      // Loop and re-read; the snapshot at the top is also the deadline re-read
      // that tells a just-completed agent from a real timeout.
    }
  }

  async listAgents(): Promise<AgentSnapshot[]> {
    const runtimes = await this.#runtimes.all();
    const groups = await Promise.all(
      runtimes.map(async (runtime) =>
        (await runtime.listThreads()).map((thread) => ({ runtime, threadId: thread.id })),
      ),
    );
    const targets = groups.flat();
    const agents: AgentSnapshot[] = new Array(targets.length);
    let next = 0;
    const worker = async () => {
      while (next < targets.length) {
        const index = next++;
        const target = targets[index]!;
        agents[index] = await target.runtime.snapshotFor(target.threadId);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(LIST_READ_CONCURRENCY, targets.length) }, worker),
    );
    return agents;
  }

  async close(): Promise<void> {
    await this.#runtimes.close();
  }
}
