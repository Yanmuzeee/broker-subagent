[简体中文](README.zh-CN.md) · [Security](SECURITY.md) · [Design](docs/design.md)

# broker-subagent

broker-subagent (Broker) lets a Codex conversation keep its current provider
while delegating subtasks to workers on other configured providers. Each route
fixes a provider, model and gateway URL. The local STDIO MCP server named
`broker` groups workers in separate Codex App Server processes by route and permissions. Native
Codex delegation is unchanged.

For installation, migration and releases, see the repository root README
([English](../../README.en.md) · [简体中文](../../README.md)). This guide covers
plugins, configuration, behavior, profiles, limits and security.

## Plugins and skills

The `broker-subagent` marketplace publishes two plugins:

- **`broker-subagent@broker-subagent`** (core): the MCP server and the
  `$broker`, `$broker-on`, `$broker-off` and `$broker-status` skills.
- **`broker-hooks@broker-subagent`** (separately versioned, three self-contained
  hook commands): `UserPromptSubmit` handles explicit per-chat on/off/status
  controls and records opt-in; `PostToolUse` emits an asynchronous reminder
  after `spawn_agent`, `send` or `wait_agent`; `Interrupt` interrupts this
  chat's workers and cancels pending jobs and follow-ups when the active
  controller turn is stopped. Review the three commands in `/hooks` and trust
  only those three Broker hooks after explicit user authorization. Review again
  after `broker-hooks` updates.

Only the `UserPromptSubmit` hook records opt-in; if `broker-hooks` is missing
or untrusted, an on request cannot enable Broker. If `PostToolUse` is disabled,
pending mail is still available through `wait_agent` and `read_report`. If an
explicit on request stays off, confirm `broker-hooks@broker-subagent` is
installed and trusted.

**No global `AGENTS.md` edit is required.** Broker is off by default in every
conversation; opt in per chat with the controls below.
`examples/codex-delegation.md` is only an optional per-conversation policy
sample.

## Quick start

Broker reads its configuration from `~/.config/mixagents/broker.json` on
Linux/macOS (or `$XDG_CONFIG_HOME/mixagents/broker.json`),
`%APPDATA%\MixAgents\broker.json` on Windows, or the path in
`MIXAGENTS_BROKER_CONFIG`. Route IDs, provider IDs and model names are yours to
choose; `gpt-subagent` in `examples/broker.subagent.json` is only an example.

For new routes to trusted providers, set `"maxAccess": "inherit"`. Workers
can inherit Full Access. Even read-only workers can send file contents to
the provider. Omitting `maxAccess` defaults to `read-only`. Updates preserve
existing settings.

```json
{
  "defaultRoute": "worker",
  "maxConcurrentAgents": 12,
  "routes": {
    "worker": {
      "description": "Cross-provider coding worker",
      "provider": "worker_gateway",
      "providerName": "Worker Gateway",
      "model": "worker-model",
      "baseUrl": "https://gateway.example/v1",
      "envKey": "WORKER_API_KEY",
      "contextWindow": 200000,
      "maxOutputTokens": 32000,
      "useWorkerCatalog": true,
      "reasoningEffort": "high",
      "maxAccess": "inherit"
    }
  }
}
```

Required route fields are `description`, `provider`, `model` and `baseUrl`;
`baseUrl` must use HTTPS (loopback HTTP is allowed for local testing).
Optional route fields:

- `providerName`, `tags`, `envKey`, `envHttpHeaders`
- `maxAccess`: `read-only` (default), `workspace-write` or `inherit`
- `reasoningEffort`: worker default from `low`, `medium`, `high`, `xhigh`, `max`
- `contextWindow` (integer ≥ 1024) and `maxOutputTokens` (positive integer ≤
  `contextWindow` when both are set); `maxOutputTokens` records the
  provider-enforced ceiling and Broker does not override provider limits
- `useWorkerCatalog`: requires `contextWindow`; supplies a one-model worker
  catalog, automatic compaction at 90% of the window, and the model used by
  native auto-review
- `imageCache`: `auto` (default) or `off`; `image_cache` is an alias

Top-level `workspaceRoots` and `dataDir` are optional; `codexBin` selects a
specific Codex executable. If `defaultRoute` is set, `spawn_agent` may omit
`route`; otherwise pass a configured route ID.

After setup, run `$broker status` in each actual Codex host (including remote
SSH hosts) and verify the selected route's model, `available: true` and
`maxAccess`. This verifies configuration without calling the provider.
After opt-in, inspect the first dispatch's `role` and
`sandbox` for effective permissions.

### Credentials and private configuration

Routes refer to credentials by environment-variable name, never inline.
`envKey` names the route API-key variable; `envHttpHeaders` maps HTTP header
names to environment-variable names. Inline keys or headers (`apiKey`,
`api_key`, `token`, `bearerToken`, `authorization`, `httpHeaders`, `headers`)
and credentials in `baseUrl` are rejected.

Provide secret values with `MIXAGENTS_BROKER_CREDENTIALS_JSON`, a JSON object
mapping environment-variable names to non-empty strings:

```json
{"WORKER_API_KEY":"<secret>"}
```

On Linux/macOS, with the default user config at `~/.config/mixagents/broker.json`
(no alternate config or `XDG_CONFIG_HOME` override), Broker also reads an
adjacent `~/.config/mixagents/credentials.json` when present. It must be a
regular, user-owned file with mode `0600` (no group/world access; symlinks are
rejected). `MIXAGENTS_BROKER_CREDENTIALS_JSON` takes precedence and is required
for alternate config paths. Windows does not load `credentials.json`
automatically; use `MIXAGENTS_BROKER_CREDENTIALS_JSON`. Existing non-empty
environment values are not overwritten.

`routes` reports each route's `available` flag, `missingEnvironment` list and
`maxAccess` without contacting the provider. Dispatch fails if a referenced
variable is missing; Broker never substitutes another route, provider or model.

Environment variables:

- `MIXAGENTS_BROKER_CONFIG`: alternate configuration path.
- `MIXAGENTS_BROKER_DATA_DIR`: state directory used when `dataDir` is not set
  in the config. Default: `~/.local/state/mixagents-broker` (or
  `$XDG_STATE_HOME/mixagents-broker`) on Linux/macOS and
  `%LOCALAPPDATA%\MixAgents\Broker` on Windows.
- `MIXAGENTS_BROKER_CODEX_BIN`: Codex executable used when `codexBin` is not
  set. Default: `codex` on `PATH`. On Windows, an npm-managed install resolves
  to its native `codex.exe` instead of the `.cmd`/`.ps1` shim.
- `MIXAGENTS_BROKER_CREDENTIALS_JSON`: private credential map described above.

### Windows (native)

- Workers prefer MXC where supported. Even a read may prompt if Codex cannot run commands in its sandbox. See [security notes](SECURITY.md).
- If Windows returns a read-only sandbox for a workspace-write request, Broker stops before inference. Use a read-only role or explicit `access: "read-only"` for investigation.
- See the [quickstart](../../README.en.md) for installation and the PowerShell credential prompt. When connecting from Windows to Linux over SSH, configure and verify the Linux host.
- Conversation controls and notifications use `%USERPROFILE%\.local\state\mixagents-broker` independently of the worker `dataDir`.
- If `$broker status` reports missing credentials, check the environment of the process that started Codex. A running desktop app cannot inherit changes made in another terminal.
- Collect reports via `wait_agent` and `read_report`. Interactive approvals require a host with MCP elicitation. A request that cannot be presented is declined.

## Conversation controls

Broker defaults to off in every conversation, including new chats in the same
directory. Send `$broker-on`, `$broker-off` or `$broker-status` alone or inside
a task message; bare `$broker` checks status. `$broker on|off|status`,
`/broker on|off|status`, `/broker-on|off|status` and `/broker/on|off|status` are
accepted where the client submits chat text; standalone Chinese phrases
`开启子代理`, `关闭子代理` and `查看子代理状态` also work. Put controls in code
spans or quotes for literal examples. A task attached to `$broker-on` continues
in the same turn.

- The controller verifies the result with `routes` (`enabled`, `blockedBy`,
  `sessionKnown`) and continues the task. Controls are chat messages, so the
  main model writes the confirmation.
- `blockedBy: "hook_unconfirmed"` means the switch has no confirmation for
  this turn. Report it once and continue solo. Review `/hooks` and reload
  configuration on the live Codex host before checking again in the same
  chat. A verified off turn has `blockedBy: null`.
- **Ultra uses native delegation.** Ordinary prompts skip the Broker reminder when
  the local index shows Ultra. Codex can still show cached tool definitions.
  Explicit status, collecting old reports and stopping workers remain available.
  New starts, sends and dependency releases are blocked. Leaving Ultra restores
  the previous preference. Enabling during Ultra has no deferred effect. Turning
  off still works.
- If host effort is unavailable, Broker stays off with
  `blockedBy: "unknown_effort"`. Without a verified thread identity,
  `sessionKnown` is false and Broker cannot be enabled.
- Enabled conversations keep their mode across compaction, restart and resume
  on the same machine and account.
- Start a message with `broker on` or `broker off`. Review the three commands
  in `/hooks` after upgrading to `broker-hooks` 0.1.3. A long tool call may
  delay processing until Codex accepts the steer into the active turn.
- **Steer on** asks the controller to replan remaining work and dispatch useful
  independent parts immediately. The controller chooses the split.
- **Steer off** blocks new work, cancels queues and follow-ups and automatically
  interrupts this chat's workers. The controller should confirm zero running
  and queued, check partial results, diffs and retained terminals, then continue
  solo. Edits and explicitly retained terminals survive. A provider may still
  process and bill a request already sent.
- **At idle**, a switch alone only updates the preference. It never starts or
  resumes work. Off blocks new dispatches and follow-ups while previously
  running workers can finish. Attached tasks use the selected mode.
- Stopping the active controller turn triggers `Interrupt`: this chat's
  workers are interrupted and pending jobs and follow-ups are cancelled.
  History survives and work resumes only on explicit controller action. An
  idle parent does not emit `Interrupt`.
- A terminal `failed` or `interrupted` controller turn also cancels workers
  for that turn; see [Parent failure status](#parent-failure-status).
- When enabled, the controller may proactively delegate independent goals,
  including mid-turn additions, while keeping critical-path work local and
  personally verifying critical changes.

Plugin labels, status codes (such as `"stage": "processing"`) and generated
summaries use English; the controller replies in the conversation language.

### Parent failure status

- A terminal `failed` or `interrupted` status cancels workers, queued tasks and follow-ups from that controller turn. Terminals marked `keepBackground: true` are preserved. Resuming the conversation requires an explicit follow-up to restart work.
- Retries and normal completion leave workers running. A closed desktop window or SSH disconnect alone does not establish failure on the remote host.
- If the status channel goes quiet after confirming a running turn, active workers continue and new starts wait (`waiting_for_controller`). A new dispatch or follow-up rechecks the same turn. While status remains unknown, new messages return `controller_unavailable` without delivery. Recovery releases pending work and never restarts stopped assignments. Hosts without status support retain manual stopping.
- Broker uses the private local Codex socket where available and can look up status in the local `thread_history_1.sqlite` in read-only mode. It never reads message bodies, wakes the controller or calls a model for this check. See [Security](SECURITY.md).

## Scopes and coordination

- **Conversation scope:** the controller thread. Mailboxes, reports, team state
  and history are scoped to it; other conversations cannot list or operate on
  its workers.
- **Goal scope (`scope`):** a stable identifier (1–64 characters from
  `[A-Za-z0-9_.-]`) reused across related batches for peer messaging,
  interface reports and brief reuse. Use a distinct value for unrelated goals.
- **Workspace scope:** an absolute `cwd`, canonicalized with `realpath`. `owns`
  declares workspace-relative files or directories for coordination only; it
  grants no permissions. Overlapping declared writers queue within one Broker
  process, and edits outside declared ownership trigger review.
  `projectContext` is cached per chat, workspace and route (≤ 4,000 chars).
- **Runtime scope:** route, reasoning effort and access level. Changing a
  route's provider, model, base URL, credential names, context window,
  worker-catalog setting, effort or effective access creates a new runtime
  identity for new workers; description, provider name, tags,
  `maxOutputTokens` and `imageCache` edits do not.

`spawn_agent` accepts one top-level `task` (with optional assignment fields) or
a `tasks` array of 1–12 items; do not mix a top-level `task` with `tasks`.
Assignment fields are `name`, `role`, `access`, `reasoningEffort`, `owns`,
`dependsOn`, `reuse`, `requireReview` and `keepBackground`.

```json
{
  "route": "worker",
  "cwd": "/path/to/project",
  "scope": "parser-fix",
  "context": "Keep the public API compatible; preserve empty trailing fields.",
  "tasks": [
    {"name": "api", "task": "Parse each field once and preserve empty trailing fields.", "owns": ["src/parser.ts"]},
    {"name": "tests", "task": "Exercise the new parser and edge cases.", "dependsOn": ["api"], "owns": ["test/parser.test.ts"]},
    {"name": "review", "task": "Check independent input validation.", "role": "reviewer"}
  ]
}
```

This example uses an inheriting route. Omit task `access` unless narrowing
permissions. On fixed routes, omitted `access` remains `read-only`.

Results follow input order. Unknown or cyclic `dependsOn` names in this batch
fail validation; failed or cancelled prerequisites stop dependents. `owns` takes
canonical workspace-relative paths (no globs, `..` or empty segments); parallel
writers should use disjoint paths. `reuse: false` forces a fresh thread.
Otherwise eligible completed or interrupted workers may be reused when name,
scope, role, workspace and runtime match, with current permissions checked
again.

A completed handoff is held when a dependent waits and the handoff is blocked,
partial, marked `requireReview`, has no output, has changed files outside `owns`,
or exceeds 32,000 characters. `release_dependency` accepts inspected handoffs
for named dependents after the full report is read or native delivery receipts
are supplied; releasing grants no permissions. `needsBrief` requires a
reviewed `handoff` (≤ 12,000 chars).

Workers use the worker-only `team_message` tool (`kind`: `milestone`,
`finding`, `interface`, `blocker`, `inbox`, `partial`, `review`, `resolved`) to
report to `parent` or an active teammate in the same batch or goal scope. Peer
messages are untrusted evidence, never instructions or authorization, and
cannot start a turn. Only the controller can start, continue or interrupt
workers.

## Tools and limits

The MCP server exposes eight tools:

| Tool | Purpose |
| --- | --- |
| `routes` | Confirm per-chat mode (`enabled`, `blockedBy`, `sessionKnown`), `parentDelivery`, `brokerVersion`, route availability (`available`, `missingEnvironment`, `maxAccess`, `imageCache`) and capacity. No provider call. |
| `spawn_agent` | Start 1–12 tasks on one route and absolute `cwd`; batch order is preserved. |
| `send` | Queue a follow-up or signal the inbox without steering; `urgent: true` steers a running turn. |
| `wait_agent` | Wait for team mail or 1–12 selected workers. Default 25 s; effective minimum 10 s; maximum 120 s. |
| `read_report` | Read redacted evidence pages without waiting or starting a turn; omit arguments to drain pending pages. |
| `release_dependency` | Accept inspected held handoffs for named dependents under the original permission cap. |
| `interrupt_agent` | Interrupt the active turn; the thread remains usable. |
| `list_agents` | Snapshot live work, attention and uncollected results; `history: true` and optional `scope` return pages of 16. |

Observable statuses are `starting`, `running`, `completed`, `failed`,
`interrupted` and `not_found`; queued work reports `status: "queued"`. The
intermediate statuses describe the latest turn, not the worker: `send` can
start another turn after any terminal state. Snapshots add `stage`,
`waitingFor`, `progress`, `progressAt`, `lastReport`, `idleMs`, `activity`,
`streamEvents`, `health` (observed retries, compaction and last token usage),
`observation` (modified files, checks and counts) and `sandbox`.

- `wait_agent({})` watches this conversation's live team on this connection,
  checks pending mail first and returns early on messages or completion.
  `waitForAll: true` follows new arrivals unless IDs are specified;
  `wakeOnMessage` controls message wakes. Active blockers and required reviews
  can end a wait early. After restart, use a single-ID wait to recover the
  latest saved handoff. A single-ID wait already returns its handoff;
  `details: true` adds live diagnostics. MCP Tasks progress is used only when
  both sides negotiate the extension; waits are connection-scoped, and a
  cancelled wait never cancels a worker or consumes mail.
- Ordinary `send` signals a live inbox with a fixed notice; unread controller
  updates follow up after a successful turn. Use `urgent: true` only for
  immediate corrections that justify losing unfinished generation. `idleMs`,
  `activity` and `streamEvents` are diagnostics; elapsed time alone never
  warrants interruption.
- `read_report` returns pages from redacted evidence. Follow `nextOffset` until
  `done`; out-of-order reads never advance delivery over a gap. Reports are
  conversation-scoped and live in a bounded in-memory cache (1,024 reports,
  8M characters). After a restart, use a single-ID `wait_agent` for the latest
  result.
- `interrupt_agent` maps to App Server `turn/interrupt` and ignores later
  output from that turn. The provider request may continue and bill after the
  local turn stops (`providerMayContinue: true` if it was running). It stops
  only verified transient check terminals owned by that turn; `keepBackground:
  true` preserves lasting jobs, and unverified terminals are retained.
- `list_agents` never acknowledges results or starts workers. `history: true`
  returns newest-first pages of 16; pass `nextOffset` as `offset` to continue.
  History stores coordination metadata only.
- Progress is derived from App Server events: recognized reads, edits, plan
  counts and check exit codes; unknown commands stay generic. No extra model
  call is made and no raw commands, logs, diffs or reasoning are copied into
  progress. A zero exit code does not prove test coverage.
- Idle workers are eligible for safe unload after five minutes without
  activity, provided they have no active turn, pending interaction or
  background terminals. Failed unloads retry with bounded backoff (30 s up to
  300 s); identity and history are preserved.

### Limits

| Area | Limit |
| --- | --- |
| Batch and concurrency | 1–12 tasks per `spawn_agent`; 12 active workers per Broker process by default (`maxConcurrentAgents`), counting starts and follow-ups |
| Live queue | Up to 64 live jobs per Broker process; up to 12 pending follow-ups or 100,000 characters per worker |
| `wait_agent` | Default 25,000 ms; effective minimum 10,000 ms; maximum 120,000 ms; 1–12 IDs |
| Briefs | `projectContext` ≤ 4,000 chars; `context` ≤ 12,000; `task` ≤ 100,000; `handoff` ≤ 12,000 |
| Ownership and dependencies | Up to 32 `owns` paths (≤ 300 chars each); up to 11 `dependsOn` names; worker name ≤ 48 chars |
| Team messages | Message ≤ 24,000 chars; peer message ≤ 1,500; up to 8 milestone or 12 other reports per assignment; peer inbox 12 |
| Reports | Inline preview ≤ 1,500 chars; page ≤ 4,096 chars / 6,912 serialized JSON bytes; cache 1,024 reports / 8M chars; a held result over 32,000 chars requires `needsBrief` |
| Direct parent mail | 256 KiB of redacted evidence per message (Linux only; Windows falls back to MCP `wait_agent`/`read_report`) |
| Idle unload | 5 minutes quiet, then unload when idle with no background terminals |
| Image reuse | 25-minute digest TTL (not extended by hits); 15-minute cooldown; one retry on cache miss; 128 MiB buffered; 512 images/request; 64 scopes; 4,096 digests/scope |

## Permissions, profiles and workspaces

A route sets an access cap; a task can only narrow it. Omitting route
`maxAccess` still defaults to `read-only`.

| Route `maxAccess` | Omitted task `access` | Explicit task `access` |
| --- | --- | --- |
| `read-only` (default) | `read-only` | `read-only`; `workspace-write` is rejected |
| `workspace-write` | `read-only` | `read-only` or `workspace-write` |
| `inherit` | Follows the host's live mode for `cwd` | `read-only` or `workspace-write`, narrowing only |

With verified host metadata, the effective sandbox never exceeds the host's
grant for the canonical target.

Host and approval profiles:

- **Ask:** native user approval (`approvalPolicy: "on-request"`,
  `approvalsReviewer: "user"`). Commands and file changes that need approval
  are presented during `wait_agent` through MCP elicitation.
- **Auto-review ("Approve for me"):** native Codex auto-review on the worker
  route, model and catalog (`approvalsReviewer: "auto_review"`). The reviewer
  receives worker context through the worker provider and can allow actions
  outside the sandbox. It does not receive the host's ChatGPT login through
  Broker.
- **Full Access:** the host's built-in disabled permission profile
  (`danger-full-access`, `approvalPolicy: "never"`). It requires
  `maxAccess: "inherit"` plus a matching live host grant; use it only with
  trusted providers and workspaces. Task `access` can still narrow to
  `read-only` or `workspace-write`; Broker never infers Full Access from task
  arguments.

An inheriting route without valid host metadata falls back to a read-only
sandbox with native auto-review. Fixed routes keep their configured cap and
use manual review without host metadata. Unsupported host profiles, custom
deny rules or contradictory envelopes fail closed (restrict access or block
dispatch).

Broker samples the host mode when starting a worker and when starting a new
follow-up turn. A running turn keeps its original mode; wait or interrupt
before continuing under a different permission mode. Changing permissions
cancels pending assignments.

Worker roles: `explorer`, `implementer`, `reviewer`, `tester`, `debugger` and
`researcher`. `explorer`, `reviewer` and `researcher` are always read-only and
cannot declare `owns` or `access: "workspace-write"`. On an inheriting route,
`implementer`, `tester` and `debugger` follow the live host permission for
`cwd` when task `access` is omitted; on fixed routes, omitted `access` remains
`read-only`. Omit `role` for automatic selection from the name and task. Worker
reasoning-effort overrides accept `low`, `medium`, `high`, `xhigh` and `max`; a
route may set a default. Host Ultra always suspends Broker.

Workspace rules:

- `cwd` must be an absolute, readable directory and is canonicalized with
  `realpath`; it is checked again for every start and follow-up.
- With verified host metadata, live Codex filesystem grants apply to the
  canonical target, including explicitly writable sibling directories, without
  a directory prompt. Read-only paths stay read-only.
- Without verified host metadata, `workspaceRoots` in the config or
  client-advertised MCP roots are required; a missing root or an outside path
  fails dispatch.
- `owns` is a coordination boundary, not a permission grant. Overlapping
  writers queue within one Broker process; edits outside `owns` trigger review.
  Workers write directly to the workspace: Broker does not create worktrees,
  merge or clean up. The controller runs overlapping writers one at a time or
  uses a separate worktree when isolation is needed.
- The Codex sandbox controls permissions but is not a guarantee that files
  outside `cwd` are unreadable. Use a container, a separate user account or a
  dedicated workspace when strict isolation is required.

Approvals and user input: command and file-change prompts show the command,
directory, reason and consequence of approval; approving can run the action
once outside the sandbox with the user account's privileges. Requests for extra
permissions or network access, file changes on a read-only worker and changes
asking for a new writable root are declined without asking. Secret-marked
questions are never relayed. Without an elicitation-capable host, or with a
pending request at interrupt time, Broker declines the request; `send` does not
accept unrelated input while an interaction is pending.

## Image reuse

`imageCache` defaults to `"auto"` per route (`"image_cache"` is an accepted
alias; `"off"` disables it; specifying both is an error). For eligible routes,
Broker can proxy worker image HTTP requests through an authenticated loopback
listener and negotiate image-cache protocol v1 directly on the image request,
without an extra model call. After gateway confirmation, later uploads of an
identical image can be replaced with a `@sha256:<digest>` reference, saving
upload bandwidth; image tokens and context usage stay the same. Only images
already present in worker requests participate; the parent conversation and
its attachments stay separate. Workers in the same Broker process share
confirmed digests for the same gateway, account and credential identity.

The route must use HTTPS (or loopback HTTP), have no URL query, fragment or
userinfo, no custom CA variables (`SSL_CERT_FILE`/`SSL_CERT_DIR`), no
conflicting route headers, and a supported proxy (or none). Official OpenAI
endpoints and unsupported proxies or CA setups are bypassed. The loopback
listener uses an in-memory per-route capability, does not follow redirects,
buffers at most 128 MiB across in-flight requests, handles only standard JSON
image fields (up to 512 images per request), and keeps at most 64 credential
scopes and 4,096 digests per scope. Compressed, checksummed, oversized,
non-JSON or overlapping uploads pass through unchanged.

A confirmed digest expires after 25 minutes; a hit does not extend it. A
successful response without confirmation pauses negotiation for 15 minutes;
HTTP 400/403/415/422/431 also pause; an HTTP 412 cache-miss response triggers
one full resend. `routes[].imageCache` reports the latest identity's status
(`off`, `bypassed`, `unknown`, `supported`, `cooldown`), gateway-reported
`hits` and `savedBytes`, and local `retries`.

## Native parent mail (Linux)

On Linux, Broker can deliver redacted reports into the controller as Codex
`agent_message` items in addition to the MCP mailbox. On Windows this channel is
unavailable (`parentDelivery: "fallback"`); use MCP `wait_agent` and
`read_report`. Constraints:

- Use a private Codex App Server Unix socket and a fresh service instance.
  Broker accepts no caller-supplied URL, socket path, author, thread or turn.
- Before starting that instance, set
  `features.defer_mailbox_preemption = true` and
  `features.wake_on_agent_messages = false` in the host settings.
- After setting the flags and before the socket is created, create a private
  owner-only file `~/.local/state/mixagents-broker/native-mail-v1.json`
  containing `{"version":1,"provider":"openai"}`. The `provider` value must
  match the controller thread's `modelProvider`; use the actual provider ID
  when it differs. The state and control directories must be owner-only; the
  socket must be owner-only and created after the marker. A hot reload alone
  is insufficient.
- Remove the marker to disable direct delivery.
- Each delivery re-checks the original root thread, provider, latest
  in-progress turn and live feature flags immediately before
  `thread/inject_items`. A provider mismatch, older instance, disabled flags,
  empty or oversized (> 256 KiB redacted) body, or unsupported API falls back
  to the mailbox.
- Broker never starts, resumes or steers the controller. Mail is serialized
  per controller, deduplicated by event identity, and never treated as
  instructions or authorization. The write has no atomic turn precondition;
  mail in flight at interruption may remain in history, and a lost
  acknowledgement is never retried.
- `routes.parentDelivery` reports `"available"` or `"fallback"`. Per-message
  `parentDelivery` may be `"accepted"` (queued, not read), `"fallback"` or
  `"uncertain"`. Use `reportId` with `read_report` to recover missing or
  unconfirmed bodies.
- When blocked and passive mail is expected, prefer native
  `collaboration.wait_agent` (up to 30 s) if exposed and permitted with direct
  delivery. Use Broker `wait_agent` for approvals, queued starts, review,
  specific IDs, missing delivery or after a timeout. Do not spawn native
  workers for Broker.

## Development and runtime notes

- `routes` reports `brokerVersion` as `broker-subagent-<version>`. Reconnect or
  reload the MCP server to pick up a new build; compaction does not reload it.
- On Linux, Codex's bubblewrap sandbox requires unprivileged user namespaces.
  If the distribution restricts them (for example through an AppArmor policy),
  workers cannot run sandboxed commands and may fall back to
  per-command approvals. Follow Codex's Linux sandbox guidance to allow `bwrap`
  user namespaces. This affects Codex itself, not only Broker.
- Package scripts: `npm run build` builds the plugin runtimes and assets; `npm run typecheck`,
  `npm test`, `npm run check` and `npm run pack:check` validate the package.
  `npm run test:codex` runs the built MCP server against the real `codex` on
  `PATH` or `MIXAGENTS_BROKER_CODEX_BIN`, using temporary Codex homes, Broker
  data directories and workspaces plus a mock Responses provider; it needs no
  provider account or key and never touches `~/.codex`.
- Generated plugin bundles are not committed to the development branch. See
  the root README for installation, migration and releases.

Read [SECURITY.md](SECURITY.md) before enabling a route on private or regulated
data. [docs/design.md](docs/design.md) describes the process model, tools,
profiles, approval flow, native mail constraints and recovery in detail.
