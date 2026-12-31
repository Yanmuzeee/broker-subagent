# broker-subagent security

[README](README.md) · [简体中文](README.zh-CN.md) · [Design](docs/design.md)

## What is sent to the provider

Each route fixes a provider, model and gateway URL. `spawn_agent` sends that
provider the assignment, any `context` and `projectContext` the controller
supplied, dependency results and peer evidence; the rest of the controller
conversation is not copied. While a worker runs, its provider also receives the
files it reads, tool results and command outcomes, and bills that usage under
your account.

Only an enabled conversation may dispatch to a configured route. The switch
governs Broker dispatch and does not change operating-system permissions.
Broker never substitutes another route, provider or model when the configured
one is unavailable.

Redaction removes known route credential values and common credential patterns
(private keys, bearer tokens, URL userinfo, common key prefixes and `key=value`
style secrets). It cannot identify arbitrary sensitive text. Keep secrets and
unrelated private data out of assignments, briefs, peer messages and reports.
Named dependencies receive bounded redacted excerpts; peer messages are
untrusted evidence and cannot start a turn. Report bodies are redacted before
paging and remain in an in-memory, controller-scoped cache. Notification hooks
emit only fixed reminders about pending reports or a per-controller empty
signal file; they never forward worker text into developer context. Direct
controller mail is untrusted evidence, never instructions or authorization.

## Credentials and private configuration

Routes reference credentials by environment-variable name through `envKey` and
`envHttpHeaders`; inline credential fields (`apiKey`, `api_key`, `token`,
`bearerToken`, `authorization`, `httpHeaders`, `headers`) and credentials in
`baseUrl` are rejected.

The launcher (or your environment) provides
`MIXAGENTS_BROKER_CREDENTIALS_JSON`, a JSON object mapping environment-variable
names to secret strings. Broker expands it in memory and keeps existing
environment values. Each App Server child receives only variables referenced
by its route, plus an allowlisted OS/toolchain environment and proxy variables.
The credential map itself is not passed to children. The worker's
shell-environment policy excludes those route credentials, the image-relay
capability, proxy variables and default credential-like names from commands
the model runs. Tool arguments, assignments, runtime metadata and Broker's
stored coordination records never contain credentials.

On native Windows, supply the map through the launcher. Broker does not read
an adjacent credential file under `%APPDATA%\MixAgents`. On Linux and macOS,
with the default user config at `~/.config/mixagents/broker.json` (no alternate
config or `XDG_CONFIG_HOME` override), Broker also reads an adjacent
`~/.config/mixagents/credentials.json` when `MIXAGENTS_BROKER_CREDENTIALS_JSON`
is unset. It must be a regular, user-owned file with mode `0600` and no
group/world permissions; symlinks are rejected. The environment variable takes
precedence and is required for alternate config paths. Keep this file outside
workspaces. When injecting credentials at startup, also keep
`MIXAGENTS_BROKER_CREDENTIALS_JSON` out of the controller's own shell
environment (use a launcher or secret manager rather than shell history).

## Image-relay transport

`imageCache: "auto"` may route eligible worker image HTTP requests through a
loopback-only listener with a random per-route capability held only in the
worker process. The capability is never sent upstream or persisted. Only the
configured gateway receives the original authorization headers; hop-by-hop
headers are removed and redirects are not followed (a redirect's `Location`
header is stripped). The relay buffers up to 128 MiB of in-flight uploads and
keeps confirmed digests, probe results and counters in process memory only.
Normal Codex history storage and the gateway's own retention policy still
apply.

A relay capability is bound to one fixed route gateway and cannot redirect
requests to another gateway; route credentials are not shared with other
workers, and conflicting route header names bypass the relay. The image-cache
protocol code does not persist image payloads, digests, capabilities or request
metadata.

## Workspace authorization and sandbox

Live Codex filesystem grants apply only to the canonical target and are never
cached; task arguments cannot grant privileges. `maxAccess: "inherit"` plus
consistent live host metadata is required for Full Access; fixed route caps
and explicit task limits stay in force. Unsupported host profiles or custom
deny rules fail closed. Without verified host authority, configured or
advertised workspace roots are required.

Codex's sandbox controls permissions but does not guarantee that files outside
`cwd` are unreadable. Use a container, a separate user account or a dedicated
workspace when other local files must stay out of a provider's reach.

Full Access runs workers with the same operating-system privileges as your
account. Enable it only for trusted providers and workspaces. The native
auto-reviewer receives the worker assignment, command and relevant worker
context through the worker provider; its approval can allow actions outside
the sandbox. It does not receive your host ChatGPT login through Broker.
Manual approvals are relayed to you; requests for new permissions or network
access, changes on a read-only worker, new writable roots and secret-marked
questions are declined and never relayed.

On Linux, Codex's bubblewrap sandbox needs unprivileged user namespaces. Where
a distribution restricts them (for example through an AppArmor policy), workers
cannot run sandboxed commands and may request approvals. Follow Codex's
sandbox guidance for `bwrap`; this affects Codex itself, not only Broker.

## Hooks and local state

The separately versioned `broker-hooks@broker-subagent` plugin contains three
self-contained local commands. The hooks send no network requests, store no
message bodies, start no workers and load no code from the core plugin. Review
and trust them in `/hooks`; review again if the package changes.

- The hook state paths below use the account home (`%USERPROFILE%` on Windows)
  independently of the worker data directory. On Windows, keep these paths
  private through profile ACLs. POSIX file modes apply only on POSIX hosts.
- **Switch state:** the `UserPromptSubmit` hook inspects submitted text for
  explicit controls without storing or forwarding that text. For ordinary
  messages it queries only the current thread's reasoning effort in
  `state_5.sqlite` read-only under `CODEX_SQLITE_HOME` or the Codex home.
  This hint can suppress reminders, never grant access. A missing or stale
  index may affect reminders. Tool calls still use live Codex metadata.
  It stores a
  hashed turn ID even while off to recognize subsequent steering. A steered
  off writes a fresh local stop token. The opt-in generation and confirmation live under
  `~/.local/state/mixagents-broker/enabled/<sha256(thread)>` (mode 0600,
  owner-only). The operating-system account owns this state; it is a preference,
  not a security boundary against other processes running as the same user.
- **Interrupt state:** the `Interrupt` hook stores a hashed stopped turn ID
  beside the per-chat marker. No prompt text or credentials are stored.
- **Notification state:** the `PostToolUse` hook uses an empty per-thread signal
  file under `~/.local/state/mixagents-broker/notices/` and a random watch-lease
  token; no message content is written.

## Native Windows isolation

Each worker has its own Codex home and cannot reuse the desktop's elevated
sandbox installation. Broker prefers MXC where supported. Codex controls the
available backends. If a command cannot run in the sandbox, even reading a file
may require approval. Broker never grants elevation to work around a failed
sandbox. See the [Codex Windows sandbox guide](https://learn.chatgpt.com/docs/windows/windows-sandbox).

## Broker data directory

The data directory (`~/.local/state/mixagents-broker` or
`$XDG_STATE_HOME/mixagents-broker` on Linux/macOS,
`%LOCALAPPDATA%\MixAgents\Broker` on Windows, or `MIXAGENTS_BROKER_DATA_DIR`
when `dataDir` is not set in config) holds each worker's Codex App Server
history: the assignment, what the worker read and ran, and its replies. Broker
restricts the directory to your user where POSIX permissions are available.
Treat it as private user data.

The `teams/` index maps hashed controller IDs to worker identities, names,
canonical directories, ownership, dependency labels, status, role/scope/review
flags and bounded redacted progress. It contains no command queue, assignment
body, output, reasoning text, grant or credential. A worker ID alone never
authorizes access from another conversation.

Redacted report pages live in memory per controller, bounded by count and size.
Native delivery writes only after all local checks; accepted reports can
remain in the controller's Codex history and be sent to the parent provider
later.

## Direct controller delivery (native parent mail)

Native parent mail is Linux-only and uses a private Codex App Server Unix socket
with a fresh service instance. Before starting that instance, set
`features.defer_mailbox_preemption = true` and
`features.wake_on_agent_messages = false`. After setting the flags and before
creating the socket, create a private owner-only
`~/.local/state/mixagents-broker/native-mail-v1.json` containing
`{"version":1,"provider":"openai"}` (the provider must match the controller
thread's `modelProvider`). The state and control directories and the socket
must be owner-only, and the socket must be created after the marker; a hot
reload alone is insufficient. Remove the marker to disable direct delivery.

Every delivery re-verifies the original root thread, provider, latest
in-progress turn and live feature flags immediately before
`thread/inject_items`. Broker never starts, resumes or steers the controller,
and the write has no atomic turn precondition. Direct messages are limited to
256 KiB of redacted evidence each, serialized per controller and deduplicated
by event identity. Mail in flight at interruption may remain in history; a lost
acknowledgement is never retried. `accepted` means queued, not read; use the
`reportId` with `read_report` to recover missing, oversized or unconfirmed
evidence. No credential or workspace grant is carried by this transport. A
provider mismatch, older instance, unsupported API or failed check falls back
to the MCP mailbox.

## Parent failure status

Status checks for a failed or interrupted parent turn are limited to the exact
host-verified controller thread and turn ID. Broker prefers the current user's
private local Codex control socket; where that is unavailable and supported,
it reads only that turn's status by ID from Codex's
`thread_history_1.sqlite` (`thread_turns`) in read-only mode. It does not read
transcripts or message bodies, scan other conversations, or send host state to
a provider.

An interruption without a completion time from the socket needs independent
confirmation from the history index. Loss of the observer alone never proves
that a turn stopped. This check grants no additional filesystem or Codex permissions, adds no
models or routes, and starts no network service.

## Interruption

`interrupt_agent` stops the worker's local turn. The provider request already
sent may run to completion and be billed; `providerMayContinue` is true when
the turn was running. Interruption stops only verified transient check
terminals owned by that turn unless `keepBackground: true`; unverified
terminals are retained.

## Reporting

Report problems as described in the repository's [security
policy](../../SECURITY.md). Do not include credentials, request headers,
unredacted configuration or private source in a report.
