[简体中文](README.md)

# broker-subagent

`Yanmuzeee/broker-subagent` is the source repository for Broker, a Codex integration that keeps
the current Codex model while delegating selected subtasks to worker models on other configured
providers. A local MCP server groups workers by runtime in separate Codex App Server processes, and the main
conversation verifies and integrates the results.

## Repository scope

This single repository contains:

- `packages/broker/` — the current Codex integration: core plugin
  `broker-subagent@broker-subagent` and separately versioned hook plugin
  `broker-hooks@broker-subagent`.
- `packages/shared/` — [shared scheduling, report and image modules](docs/integrations.md).
- `docs/release.md` — version, migration, and rollback details.

Codex is the only supported integration today. Claude Code, DSH, and WorkBuddy are possible
future targets only; they are not implemented or supported.

## Quickstart (Linux, SSH, and native Windows)

**1. Prepare every Codex host.** On every Linux or native Windows host where
Codex runs, including remote SSH hosts, install Node.js 22.19+, Git with SHA-256
repository support (2.34+ recommended), and a current Codex CLI with plugin
marketplace and `/hooks` support. On SSH, run these steps on the remote host.
Broker needs no npm package or `npm install`.

**2. Install the stable plugins.** Stable builds come from the GitHub `stable`
branch and GitHub Releases. The same marketplace commands apply on Linux, SSH
hosts, and native Windows (in PowerShell):

```bash
codex plugin marketplace add Yanmuzeee/broker-subagent --ref stable
codex plugin add broker-subagent@broker-subagent
codex plugin add broker-hooks@broker-subagent
```

Open `/hooks` in Codex, review the three Broker hook commands
(`UserPromptSubmit`, `PostToolUse`, `Interrupt`), and trust them only with explicit user approval. Without trusted `broker-hooks`,
Broker cannot be enabled. Re-review the three hook commands in `/hooks` whenever
`broker-hooks` is updated, on every OS including Linux, SSH hosts, and Windows.

**3. Set up role-based permissions for a trusted provider.** For a new route,
explicitly set `"maxAccess": "inherit"`. Agents helping with setup should
explain the Full Access implications first, respect any limits the user
chooses, and preserve existing routes.

| Worker roles | Permissions when task `access` is omitted |
|---|---|
| `explorer`, `reviewer`, `researcher` | Always read-only |
| `implementer`, `tester`, `debugger` | Follow the controller's live permissions for the target directory, **including Full Access** |

For investigation alone, set `maxAccess` to `read-only`. Omitting the field also
keeps the route read-only. On an inheriting route, omit task `access` unless
narrowing permissions. Unverified host permissions cannot grant writes.

Create
`~/.config/mixagents/broker.json` on Linux/SSH hosts or
`%APPDATA%\MixAgents\broker.json` on native Windows; replace the placeholder
endpoint, provider, and model with your Responses-compatible service:

```json
{
  "defaultRoute": "worker",
  "routes": {
    "worker": {
      "description": "Default worker model",
      "provider": "worker_provider",
      "model": "worker-model",
      "baseUrl": "https://api.example.com/v1",
      "envKey": "WORKER_API_KEY",
      "maxAccess": "inherit"
    }
  }
}
```

Broker uses the standard Responses wire API (`wire_api = "responses"`).
On native Windows, worker state and history default to
`%LOCALAPPDATA%\MixAgents\Broker` (`MIXAGENTS_BROKER_DATA_DIR` or `dataDir`
overrides it). Advanced settings: [Broker guide](packages/broker/README.md)
([Chinese](packages/broker/README.zh-CN.md)) and
[example configuration](packages/broker/examples/broker.subagent.json).

**4. Store the API key privately.** Keep actual keys out of `broker.json` and
URLs.

On Linux/SSH, with the default config path (no `MIXAGENTS_BROKER_CONFIG` or
`XDG_CONFIG_HOME` override), create a regular, user-owned
`~/.config/mixagents/credentials.json` with mode `0600`:

```json
{"WORKER_API_KEY":"<your-api-key>"}
```

Run `chmod 600 ~/.config/mixagents/credentials.json` if needed. Alternatively,
inject the same JSON in `MIXAGENTS_BROKER_CREDENTIALS_JSON` via a launcher or
secret manager; it takes precedence over the file, and inline credentials are
rejected.

Windows does not load `credentials.json` automatically. Provide
`MIXAGENTS_BROKER_CREDENTIALS_JSON` through the Codex launcher/user environment
or a PowerShell session. This prompt-based session example keeps the key out of
command history and restores the previous variable when Codex exits:

```powershell
$previous = $env:MIXAGENTS_BROKER_CREDENTIALS_JSON
$secure = Read-Host "Worker API key" -AsSecureString
$env:MIXAGENTS_BROKER_CREDENTIALS_JSON = @{
  WORKER_API_KEY = ([System.Net.NetworkCredential]::new('', $secure)).Password
} | ConvertTo-Json -Compress
try { codex } finally {
  $env:MIXAGENTS_BROKER_CREDENTIALS_JSON = $previous
  $secure.Dispose()
  Remove-Variable previous, secure
}
```

A variable set in one PowerShell window applies only to processes started from
that session; it is not inherited by other terminals or an already-running
Codex Desktop. For Codex Desktop, set `MIXAGENTS_BROKER_CREDENTIALS_JSON` in its
launcher/user environment and restart Desktop after changing it. Never put
tokens in `broker.json`, URLs, command arguments, or shell history.

**5. Verify the installation.** Reconnect after ongoing work finishes. Run
`$broker status` in each client you use (Desktop, CLI or remote SSH). Expand the
tool result and verify the default route's model, `available: true` and
`maxAccess: "inherit"` or the chosen limit. An installing agent should call
`routes`, report these values and flag any unverified clients. This check makes
no provider call and cannot prove a write succeeded. After user opt-in, check
the first dispatch's `role` and `sandbox` for effective permissions.

**6. Opt in per conversation.** Broker is off by default and never enables itself; no global
`AGENTS.md` edit is required. Opt-in is recorded on the host only from explicit user controls:

- `$broker-on` (qualified: `$broker-subagent:broker-on`) enables Broker for this conversation; you can include a task in the same message.
- `$broker-status` (or bare `$broker`; qualified: `$broker-subagent:broker-status` / `$broker-subagent:broker`) checks status.
- `$broker-off` (qualified as `$broker-subagent:broker-off`) disables Broker for this chat.
- **During work**, steer with `broker on` to ask the controller to replan and dispatch independent parts of the current task. Steer with `broker off` to stop this chat’s workers and have the controller check partial work and continue solo.
- **At idle**, a standalone switch only changes state. It never starts or resumes work. Attached tasks continue in the selected mode. Review the three commands in `/hooks` again after updating to `broker-hooks` 0.1.3.
- Broker cancels workers on confirmed controller failure or interruption. Status outages hold new dispatches. See [parent failure status](packages/broker/README.md#parent-failure-status).

Ultra uses native delegation and skips routine Broker checks by default. You can still request status, collect previous results or stop existing workers. Leaving Ultra restores the previous preference. If `blockedBy` is `hook_unconfirmed`, check `/hooks` and reload the configuration in the host serving the original conversation. Verify the switch there before relying on it.

### Windows limitations and troubleshooting

Windows workers prefer MXC where supported. Codex may prompt for a workspace read if it cannot run the command inside the sandbox. See [sandbox limits](packages/broker/SECURITY.md).

- If `$broker status` reports `missingEnvironment`, check the environment of the process that started Codex. If PowerShell blocks the npm `codex.ps1` shim, use `codex.cmd`.
- If a worker cannot start, verify that Node.js and Codex are on `PATH`. For custom launchers set `MIXAGENTS_BROKER_CODEX_BIN` to the absolute path of `codex.exe`.
- If Codex grants only read access, Broker rejects a workspace-write dispatch before sending the task. Request read-only investigation or use a supported Windows sandbox or Linux host for writing.
- On Windows, `parentDelivery: "fallback"` is expected. The controller receives reports via `wait_agent` and `read_report`. Interactive approvals require MCP elicitation. A request that cannot be presented is declined.
- When connecting from Windows to Linux over SSH, use the remote Linux configuration. Native parent mail remains available there.

## Updates, migration, and rollback

Codex automatically checks out updated `stable` snapshots on the next App Server start.
Optionally run `codex plugin marketplace upgrade broker-subagent` to refresh manually; there is
no update timer or guaranteed live switch for an active session. Re-review
`/hooks` whenever `broker-hooks` is updated.

For legacy same-name installations only, from a source checkout run
`node packages/broker/scripts/install.mjs --migrate`; it targets the `stable` marketplace. See
[docs/release.md](docs/release.md) for versioning, migration, and rollback details.

## Security and data

Even read-only workers send the assignment, supplied context, and files they read to the configured provider,
which bills usage separately. See [Broker security
notes](packages/broker/SECURITY.md) for permissions, credential handling, redaction, hooks, and
direct delivery.

## Attribution and license

This project is based on `Utopia-V/mixagents`, with its copyright and attribution preserved.
Project code is licensed under the [MIT License](LICENSE); bundled third-party Codex components
remain under Apache-2.0 with their notices preserved.
