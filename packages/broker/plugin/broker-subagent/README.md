# broker-subagent

This plugin connects Codex to separate worker models through a local MCP server. Install `broker-hooks` from the same marketplace and re-review its three commands in `/hooks` whenever the hooks plugin is updated. Use Node.js 22.19+, Git with SHA-256 repository support, and a current Codex CLI on the Codex host.

Configure worker routes in `~/.config/mixagents/broker.json` on Linux/macOS or `%APPDATA%\MixAgents\broker.json` on Windows; Broker data defaults to `~/.local/state/mixagents-broker` on Linux/macOS and `%LOCALAPPDATA%\MixAgents\Broker` on Windows. Keep API keys outside the plugin. Windows does not auto-load `credentials.json`: set `MIXAGENTS_BROKER_CREDENTIALS_JSON` in the launcher/user environment before starting Codex; a variable set in another terminal does not reach Codex Desktop. Workers see the task and files they read.

For new routes to trusted providers, explain the Full Access implications and set `"maxAccess": "inherit"` unless the user chooses a narrower limit. Preserve existing routes. With task `access` omitted, implementers, testers and debuggers follow the controller's live permissions for the directory, including Full Access. Explorers, reviewers and researchers stay read-only. An omitted route limit defaults to read-only.

Only trust the three reviewed hooks with explicit user approval. Verify the default model, `available` and `maxAccess` in the `$broker status` tool result in each target client. Check actual `role` and `sandbox` on the first user-authorized dispatch.

On Windows, Linux native parent mail is unavailable: `routes` reports `parentDelivery: "fallback"`, so use MCP `wait_agent` and `read_report`. Approvals are relayed only when the Codex host exposes MCP elicitation; otherwise Broker declines them. Windows resolves `codex.exe` or npm-managed `codex.cmd`/`codex.ps1` shims; for other `.cmd` wrappers, set `MIXAGENTS_BROKER_CODEX_BIN` (and `codexBin` for worker routes) to the full path of `codex.exe`. Linux and SSH hosts are unchanged. See [README.en.md](https://github.com/Yanmuzeee/broker-subagent/blob/main/README.en.md) for the PowerShell secure-input example and troubleshooting.

During work, steer with `broker on` to replan and delegate or `broker off` to stop this chat's workers and continue solo after checking partial work. At idle, `$broker-on` and `$broker-off` alone only switch state. Attached tasks continue in the selected mode. Each chat starts off. Ultra suspends Broker. Manually stopping a turn signals its workers to stop, and resuming a chat never replays work automatically.
