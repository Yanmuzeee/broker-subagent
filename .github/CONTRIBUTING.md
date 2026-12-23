# Contributing

This repository is [Yanmuzeee/broker-subagent](https://github.com/Yanmuzeee/broker-subagent). Keep each agent-host integration in its own package.

## Structure

- `packages/broker/` — the current Codex integration. It contains the `broker-subagent` marketplace plugins: core `broker-subagent@broker-subagent` and the separately versioned `broker-hooks@broker-subagent` with its three local hook commands. Keep `.agents/plugins/marketplace.json` aligned with `packages/broker/plugin/broker-subagent` and `packages/broker/plugin/broker-hooks`.
- `packages/shared/` — host-independent reusable modules, including coordination and image primitives.

Claude Code, DSH and WorkBuddy integrations are not implemented yet. Add future integrations as separate packages and keep host APIs out of `packages/shared/`.

## Checks and releases

Use Node.js 22.19.0 or newer.

```bash
npm --prefix packages/broker ci
npm --prefix packages/broker run check
npm --prefix packages/broker run test:codex
npm --prefix packages/broker run pack:check
npm --prefix packages/broker run release
```

On native Windows, run `npm --prefix packages/broker run check`, then `npm --prefix packages/broker run test:windows` and `npm --prefix packages/broker run pack:check`. The full integration and release workflows run on Linux.

The integration tests use a local Codex executable (`MIXAGENTS_BROKER_CODEX_BIN` overrides `codex` on `PATH`) and a local mock provider. Do not contact real providers, commit generated plugin bundles to the development branch, or include machine settings, secrets, or private fixtures in the repository. Report security issues as described in [SECURITY.md](../SECURITY.md).
