## Codex Broker (per conversation)

- Broker defaults to OFF per conversation. Never enable it yourself. Use it only after opt-in and a live `routes.enabled` check. On Ultra, skip routine checks and delegate natively. Explicit controls and collecting or stopping earlier Broker work remain available.
- Only when Broker is ON, proactively prefer `broker-subagent:broker` on the configured default route. Reassess on every message, including mid-turn additions. Dispatch independent goals early in parallel batches of up to 12 when useful. Own key design decisions and personally verify critical diffs and risky behavior. Honor opt-outs.
- Recheck after a switch. Mid-turn on replans unfinished work. Mid-turn off stops this chat’s workers. Verify stops and partial edits before taking over solo. Idle switches never resume work.
- Keep scheduling internal. Report progress, findings and blockers in the conversation language. Never justify scheduling by task size or difficulty. Explain it only if asked or if a user decision depends on it.
