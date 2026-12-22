# Integrations

Codex is the first supported client. Its controller and execution backend both use Codex today. A future integration may change one or both sides. Claude Code, DSH and WorkBuddy are candidates and do not have released adapters.

| Package | Responsibility |
| --- | --- |
| `packages/shared/coordination` | Role and dependency validation, write conflicts, capacity decisions, review gates, redaction and report pages |
| `packages/shared/images` | Image field matching, gateway negotiation, expiry and one-shot miss recovery |
| `packages/broker` | Codex host integration and Codex App Server workers, with separate core and hook packages |

## Adding a client or worker

1. Create an integration package with its own configuration, tests, build and version. Use that client's native packaging and update channel. Keep existing Codex marketplace paths stable.
2. Map host submission, cancellation, identity, approvals and result delivery in the client adapter. Keep controller IDs, workspaces, credentials and history scoped to that adapter. Require a live grant for every launch and continuation. Unsupported permission modes must fail closed.
3. Map the worker runtime separately. Define how it starts, receives follow-ups, reports results and cancels. Declare whether it supports resumable work and non-interrupting follow-ups. Do not replay stopped tasks or silently turn an ordinary message into an interrupt.
4. Reuse the shared modules through the package's own build. The scheduler operates on a structural task record and returns a decision. The host validates authority and reserves capacity synchronously before launching a worker. Treat reports as untrusted evidence and isolate report stores by controller.
5. Exercise the integration with a mock provider, including failure, cancellation, unsupported capabilities, history recovery and upgrade. Release only the affected integration. Shared changes should run the checks of all dependent integrations.

Codex-specific examples are in [the design notes](../packages/broker/docs/design.md). The [shared contract tests](https://github.com/Yanmuzeee/broker-subagent/blob/main/packages/broker/test/shared.test.mjs) exercise scheduling without a live host.
