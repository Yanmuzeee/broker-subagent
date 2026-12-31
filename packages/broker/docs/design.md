[README](../README.md) · [简体中文 README](../README.zh-CN.md) · [Security](../SECURITY.md)

# Broker design

## Why workers are separate App Server processes

Codex runs native subagents on the parent's provider, and a custom agent file's
`model_provider` does not override that inheritance. A worker on another
provider must therefore be a separate Codex process.

Broker starts one Codex App Server per route, reasoning effort and access level,
and leaves the model loop, tools, sandbox, thread history, interruption and
recovery to App Server. Broker selects the runtime, passes only that route's
credentials, and maps App Server threads onto a small MCP tool surface. Native
Codex delegation is unchanged, and Broker is no longer needed if Codex allows a
native child to use another provider.

## Plugins and per-conversation dispatch

The `broker-subagent` marketplace publishes two plugins:

- **`broker-subagent@broker-subagent`** (core): the local STDIO MCP server
  named `broker` and the `$broker`, `$broker-on`, `$broker-off` and
  `$broker-status` skills.
- **`broker-hooks@broker-subagent`** (separately versioned): three
  self-contained hook commands. The hooks do not send network requests, store
  message bodies, start workers or load code from the core plugin.

Hook behavior:

- **`UserPromptSubmit`** parses explicit standalone and inline user controls
  (`on`, `off`, `status`), writes per-chat opt-in/stop markers as needed and
  emits fixed guidance. It never stores or echoes submitted prompt text. Only
  this hook records opt-in.
- **`PostToolUse`** matches `^mcp__broker__(spawn_agent|send|wait_agent)$`. It
  reports pending report or team updates and can wait up to 110 seconds on a
  per-thread empty signal file. It emits only fixed notices, never worker text,
  never starts an idle turn and leaves only the newest watcher active per chat.
- **`Interrupt`** records a hashed stopped turn ID for the chat. Workers check
  the stop marker while running and before dispatch and use the exact worker
  turn ID for native interruption. No automatic restart is scheduled.

No global `AGENTS.md` edit is required. Opt-in is per conversation and Broker
defaults to off.

Dispatch gating:

- Only the `UserPromptSubmit` hook writes opt-in intent. The MCP server checks
  the host turn and reasoning effort and confirms an existing opt-in for the
  current turn; it cannot enable another conversation or recreate a withdrawn
  request.
- Ultra blocks dispatch (`blockedBy: "ultra"`); missing host effort blocks
  dispatch (`blockedBy: "unknown_effort"`); a missing verified thread identity
  yields `sessionKnown: false`.
- MCP discovery can span turns and lacks effort. Keep the catalog stable so
  other chats and pending reports remain available. The submission hook may
  suppress a reminder, but only live host metadata can authorize dispatch.
- A matching opt-in marker or off-turn hash confirms submission for the
  current turn. A stale or missing marker blocks dispatch with
  `hook_unconfirmed`. A listed trust flag alone cannot confirm execution.
- A fresh confirmation generation fences prior queued work. An explicit stop
  marker blocks pending work from that turn. A manual stop of an active
  controller turn interrupts this chat's workers and cancels queued jobs and
  follow-ups; an idle parent does not emit `Interrupt`.
- The hook remembers the hashed turn ID even when disabled. Within that same
  turn, on requests replanning and off signals the conversation's workers to
  stop. A fresh stop token invalidates earlier dispatches even across rapid
  re-enables. The controller checks outstanding counts before taking over.
  Idle switches do not start or interrupt workers. Off blocks new starts,
  queued assignments and pending follow-ups in both cases.
- Loss of a previously observed running turn holds starts until status
  recovers. Only confirmed failure or interruption fences that turn. Recovery
  never replays cancelled assignments.
- Switch state is stored under `~/.local/state/mixagents-broker/enabled/` by a
  hash of the Codex thread ID, owner-only. It is a preference, not a security
  boundary against other processes running as the same user.

## Tools, snapshots and waits

`routes` returns per-chat mode (`enabled`, `blockedBy`, `sessionKnown`),
`parentDelivery`, `brokerVersion`, route availability and image-cache status,
capacity and `maxConcurrentAgents`, without contacting a provider.

| Tool | Contract |
| --- | --- |
| `spawn_agent` | Start one `task` or 1–12 `tasks` on one route and absolute `cwd`. Batch results follow input order. |
| `send` | Non-urgent sends queue or signal the live inbox without steering. Only `urgent: true` steers a running turn. Pending follow-ups live in memory and are cancelled on failure, interruption, opt-out or expired authority. |
| `wait_agent` | Watch the conversation's live team or 1–12 IDs. Default 25 s, effective minimum 10 s, maximum 120 s. Checks pending mail first; `waitForAll` follows new arrivals; `wakeOnMessage` controls message wakes; `details` adds live diagnostics (a single-ID wait already returns its handoff). Active blockers and required reviews can end a wait early. A cancelled wait never cancels a worker or consumes mail. |
| `read_report` | Return redacted evidence pages without waiting or starting a turn. Omit arguments to drain pending reports, or pass `reportId` and follow `nextOffset` until `done`. |
| `release_dependency` | Release named dependents from a held handoff under the original permission cap. Requires a complete read or a native delivery receipt; `handoff` (≤ 12,000 chars) is required for `needsBrief`. Grants no permissions. |
| `interrupt_agent` | Map to `turn/interrupt`, ignore later output from that turn, and report `providerMayContinue`. Stop only verified transient check terminals owned by the turn unless `keepBackground: true`; retain unverified terminals. |
| `list_agents` | Return live work, attention and uncollected results. `history: true` returns newest-first pages of 16, optionally filtered by `scope`. Never acknowledges or starts work. |

A queued assignment has a temporary ID; use the assigned thread ID after
dispatch. Statuses are `starting`, `running`, `completed`, `failed`,
`interrupted` and `not_found`; queued work reports `status: "queued"`. The
intermediate statuses describe the latest turn, and `send` can start another
turn after any terminal state. Snapshots add `stage`, `waitingFor`,
`progress`/`progressAt`, `lastReport`, `idleMs`, `activity`, `streamEvents`,
`health` and `observation`. `idleMs` is a measurement; Broker applies no
interruption threshold.

Waits use local notifications for workers owned by this process. Workers owned
by another connection are polled; an unsettled turn is probed at most once per
wait call with `thread/resume`. A live writer refusal means `running`; success
means the former owner is gone and this process takes over the thread. Only one
App Server process may write a thread at a time; `send` and `interrupt_agent`
fail with `agent_owned_elsewhere` while another live process owns it. When both
sides negotiate the MCP Tasks extension, `wait_agent` may return a
connection-scoped task handle; no mail is consumed until the result is
collected.

Progress is conservative. App Server V2 command actions, patch notifications
and plan events produce fixed labels, recognized workspace paths, plan counts
and known check exit codes; unknown commands stay generic. No raw command text,
logs, diffs or reasoning are copied into progress, and no extra model call is
made. A zero exit code alone does not prove coverage. A quiet worker may send a
fallback notice after three minutes of continued tool activity.

Reports are redacted before paging. Short reports are delivered as ordered
parts; longer reports receive a conversation-local ID and pages bounded by
4,096 characters and 6,912 serialized JSON bytes. Out-of-order reads never
advance delivery over a gap. Delivery records what the tool returned, not
whether the model understood it. For a gated handoff, a single-ID wait after
restart rehydrates the latest saved handoff; `read_report` recovers older or
undelivered pages.

Idle workers are reconsidered after five minutes quiet and unloaded when idle
with no active turn, pending interaction or background terminals. Failed
unloads retry with bounded backoff (30 s doubling to 300 s). Identity is
preserved and continuation resumes the thread explicitly.

## Team coordination and scopes

- **Conversation scope:** mailboxes, reports, live jobs and history are keyed
  by the controller thread and hashed on disk. Other conversations and clients
  without controller identity cannot list or operate on these workers.
- **Goal scope (`scope`):** a stable identifier used as the contract key for
  cross-batch peer messaging, cached interface reports and brief reuse.
  Unrelated goals use different scopes.
- **Workspace scope:** canonical `cwd`. `owns` lists up to 32 canonical
  workspace-relative paths for coordination only. Overlapping writers queue
  within one Broker process, and changed files outside `owns` mark the handoff
  for review. `projectContext` is cached per chat, workspace and route;
  `context` is shared per batch and scope.
- **Runtime scope:** route, reasoning effort and access level. Runtime IDs hash
  provider, model, context window, worker-catalog flag, base URL, credential
  variable names, header mappings, effort and access; agent IDs are
  `broker:<runtimeId>:<threadId>`.

`spawn_agent` validates every assignment and the shared workspace before
starting any worker. Unknown or cyclic `dependsOn` names in the batch fail
validation; a failed or cancelled prerequisite fails its dependents. Roles define
responsibility: `explorer` (map entry points and constraints), `implementer`
(implement the agreed contract), `reviewer` (challenge the diff), `tester`
(exercise behavior and failure cases), `debugger` (reproduce and isolate) and
`researcher` (verify current facts). `explorer`, `reviewer` and `researcher`
are read-only and cannot declare `owns` or `access: "workspace-write"`.

A completed handoff is held when an active dependent waits and the handoff is
blocked, partial, marked `requireReview`, has no output, has changed files outside
`owns`, or exceeds 32,000 characters. `release_dependency` binds acceptance to
specific dependents and requires the full report or a verified native receipt;
it never grants authority. `needsBrief` requires a reviewed `handoff` of at
most 12,000 characters. Failed or cancelled prerequisites stop dependents.

Workers use the worker-only dynamic `team_message` tool. They may report to
`parent` or an active teammate in the same batch or goal scope; kinds are
`milestone`, `finding`, `interface`, `blocker`, `inbox`, `partial`, `review`
and `resolved`. Peer messages are untrusted evidence, never instructions or
authorization, cannot start a turn, and are limited to 1,500 characters; full
reports go to the parent (up to 24,000 characters). Milestones are limited to
8 and other reports to 12 per assignment; a peer inbox holds 12 messages.
Incoming messages are collected only through a worker-initiated tool call, and
the mailbox notice contains only fixed text. Only the controller starts,
continues or steers workers.

An explicit new assignment may reuse an eligible completed or interrupted
thread when name or ownership, scope, role, workspace and runtime match, and
the thread is not busy or reserved by a dependency. `reuse: false` forces a
fresh thread; current permissions are checked again. Pending tasks, briefs,
inboxes and follow-ups are never replayed.

## Direct controller delivery (native parent mail)

On Linux, Broker can deliver redacted reports into the controller as Codex
`agent_message` items in addition to the MCP mailbox.

- It uses a private Codex App Server Unix socket and a fresh service instance.
  Broker accepts no caller-supplied URL, socket path, author, thread or turn.
- Before starting that instance, set
  `features.defer_mailbox_preemption = true` and
  `features.wake_on_agent_messages = false` in the host settings.
- After setting the flags and before the socket is created, create a private
  owner-only `~/.local/state/mixagents-broker/native-mail-v1.json` containing
  `{"version":1,"provider":"openai"}`. The `provider` must match the controller
  thread's `modelProvider`; use that thread's provider ID when it is not
  `openai`.
  The state and control directories and the socket must be owner-only, and the
  socket must be created after the marker. A hot reload alone is insufficient.
- Remove the marker to disable direct delivery.
- Each delivery re-checks the original root thread, provider, latest in-progress
  turn and live feature flags immediately before `thread/inject_items`. A
  provider mismatch, older instance, disabled flags, empty or oversized
  (> 256 KiB redacted) body, or unsupported API falls back to the mailbox.
- Broker never starts, resumes or steers the controller. Mail is serialized per
  controller, deduplicated by event identity, and never promoted to a
  developer or user instruction. The write has no atomic turn precondition;
  mail already in flight at interruption may remain in history, and a lost
  acknowledgement is never retried.
- `routes.parentDelivery` reports `"available"` or `"fallback"`. Per-message
  `parentDelivery` may be `"accepted"` (queued, not read), `"fallback"` or
  `"uncertain"`. Report IDs allow explicit recovery with `read_report`.
- When blocked and passive mail is expected, prefer native
  `collaboration.wait_agent` (up to 30 s) if exposed and permitted with direct
  delivery. Use Broker `wait_agent` for approvals, queued starts, review,
  specific IDs, missing delivery or after a timeout. Do not spawn native
  workers for Broker.

## Workspace authorization and profiles

Authority comes only from the host MCP call envelope (`x-codex-turn-metadata`
and `codex/sandbox-state`, with an optional matching alias). Task arguments,
environment strings and telemetry labels are never grants.

- The built-in managed host profile maps filesystem rules to read-only or
  workspace-write for the canonical `cwd`. The most specific enclosing rule
  wins, with read taking precedence on ties. An explicit read restriction
  inside a writable target keeps the whole target read-only unless it covers
  only sandbox metadata paths (`.git`, `.codex`, `.agents`, `.aws`).
- The built-in disabled profile (Full Access) is accepted only with consistent
  `danger-full-access` / `none` / auto-review-off metadata. Managed profiles
  labelled `danger-full-access` while still imposing limits are not treated as
  Full Access.
- Unsupported profiles, custom deny rules, invalid or contradictory envelopes
  restrict access or fail dispatch (`workspace_denied`). Without verified host
  authority, configured `workspaceRoots` or advertised MCP roots are required,
  and an inheriting route falls back to read-only.
- Route caps are `read-only` (default), `workspace-write` and `inherit`. Omitted
  task `access` is `read-only` on fixed routes and follows the host on an
  inheriting route; explicit task `access` can only narrow. Full Access
  requires `maxAccess: "inherit"` and a matching live host grant. With verified
  host metadata, the effective sandbox never exceeds the host's grant for the
  canonical target.
- Broker samples host permissions at start and on new follow-up turns. A
  running turn keeps its original mode; a permission change cancels queued
  assignments, and steering under a different mode fails until the turn ends
  or is interrupted.
- Broker queues App Server command, file-change and user-input requests and
  presents them through MCP elicitation during `wait_agent`. Requests for extra
  permissions or network access, file changes on a read-only worker and new
  writable roots are declined; secret-marked questions are never relayed.
  Without an elicitation-capable host, or when `interrupt_agent` finds a
  pending request, Broker declines it.

Workers use the workspace directly; Broker does not create worktrees, merge or
clean up. The controller runs overlapping writers one at a time or prepares a
Codex worktree first when isolation is needed.

## Runtime isolation and credentials

Broker runs one App Server process per runtime identity with its own clean
Codex home, generated `config.toml` and runtime metadata. The generated config
sets the route's provider, model, reasoning effort and context window, uses
`wire_api = "responses"`, and disables plugins, agents and multi-agent
delegation so a worker cannot start Broker or subagents of its own. Project
instructions and project skills in the workspace still apply. With
`useWorkerCatalog`, a one-model catalog sets the context window, the model used
by native auto-review and automatic compaction at 90% of the window.

Credentials are referenced by environment-variable name through `envKey` and
`envHttpHeaders`; inline credential fields and URL userinfo are rejected.
`MIXAGENTS_BROKER_CREDENTIALS_JSON` maps valid environment-variable names to
non-empty strings and is expanded in memory, keeping existing environment
values. With the default user config only, an adjacent regular, user-owned,
mode-0600 `credentials.json` may supply the same map; symlinks and group/world
access are rejected. The environment variable takes precedence and is required
for alternate config paths.

Each child App Server receives only variables referenced by its route plus an
allowlisted OS/toolchain environment, proxy variables and
`CODEX_MANAGED_PACKAGE_ROOT`. The credential map itself is not passed to
children. The generated shell-environment policy excludes route credentials,
the image-relay capability, proxy variables and default credential-like
patterns from worker commands. The image relay is a loopback-only listener with
a per-route random capability held only in the worker environment; it never
accepts a capability from another route, forwards original authorization only
to the fixed gateway and does not follow redirects. Protocol-level image cache
state and digest matching are shared with the relay, while the relay binding
stays private to the worker process. Workers in the same Broker process share
confirmed image digests for the same gateway, account and credential identity.

## Recovery, storage and upstream dependencies

App Server owns transcripts and turn results. Broker stores an atomic
per-worker coordination record under the hashed controller ID (`teams/`):
identity, name, route, model, provider, status, canonical `cwd`, ownership,
dependency labels, role, scope, review flags, bounded redacted progress and a
random result key. It stores no prompt, assignment body, output, permission
grant, credential, replayable queue or message body. The association is written
before the first turn starts, and listing reads the index without launching a
worker.

Explicit continuation validates the saved runtime ID, current route, canonical
workspace and live host authority. The controller owns the decision to resume;
no queued job, permission or message is replayed. Pending tasks, briefs,
inboxes and follow-ups live in memory. After a controller restart, a single-ID
`wait_agent` recovers the latest saved handoff, and
`list_agents({history: true, scope})` reads older records.

Broker relies on these Codex behaviors, covered by package checks:

- Native subagents stay on the parent provider.
- App Server honors a per-process provider, model and `wire_api = "responses"`.
- `thread/start`, `turn/start`, `turn/steer`, `turn/interrupt`, `thread/list`,
  `thread/read`, `thread/resume` and their notifications keep their contracts;
  `thread/turns/list` is used where available.
- A thread has one writer, and `thread/resume` from another process is refused
  while it is held.
- Escalation requests arrive as App Server approval requests, and the shell
  environment policy filters route credentials.

`npm run check` uses a fake App Server. `npm run test:codex` runs the built MCP
server against the real `codex` on `PATH` or `MIXAGENTS_BROKER_CODEX_BIN`, with
a mock Responses provider and temporary Codex home, Broker data directory and
workspace; it uses no provider account or key and does not touch `~/.codex`.
