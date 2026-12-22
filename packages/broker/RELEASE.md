## Codex

This patch supports switching channels or rolling back immediately after Git installation, including before Codex has written the marketplace refresh metadata. The unchanged broker-hooks 0.1.0 package retains its existing trust when upgrading from the preceding split release.

Install the prebuilt Git marketplace on each Codex host.

```sh
codex plugin marketplace add Yanmuzeee/broker-subagent --ref stable
codex plugin add broker-subagent@broker-subagent
codex plugin add broker-hooks@broker-subagent
```

Review the three commands from **broker-hooks** in `/hooks`. Configure the worker provider and credentials locally. Broker starts off in each conversation. Try `$broker status` and `$broker on`.

The core plugin owns the four skills. It can update independently of hook approvals. This release supports automatic image reuse with compatible gateways and keeps worker state across restarts.

[Setup](https://github.com/Yanmuzeee/broker-subagent#readme) · [Migration and rollback](https://github.com/Yanmuzeee/broker-subagent/blob/main/docs/release.md)

For offline installation, use the marketplace archive. The source archives below require a build.
