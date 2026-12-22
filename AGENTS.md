# Broker

- Keep agent-specific integrations in separate packages. See `packages/shared/AGENTS.md` for host-independent modules.
- Keep the two Codex plugins in `packages/broker/` aligned with `.agents/plugins/marketplace.json`; see `packages/broker/AGENTS.md`.
- Keep GitHub automation in `.github/workflows/` and preserve `prompts/install-with-codex.md` as a compatibility entry point.
- Update the root and package Chinese and English READMEs together when user-visible behavior changes.
- Never publish machine settings, secrets, histories or private fixtures. Never contact real providers in tests.
- Keep the upstream copyright, MIT terms and third-party notices in source and applicable distribution bundles.
- Keep generated plugin files off the development branch. Publish only tested, self-contained bundles to the distribution branch.
