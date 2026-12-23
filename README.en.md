[简体中文](README.md) · **English**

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

## Windows

**Developer preview** · The `windows-support` branch supports building and testing from source on Windows. The steps below install both plugins in a separate Codex test directory. Verify conversation controls and worker command approvals before using the plugins for daily work.

### Build from source

Use Node.js 22.19 or later, npm, and Git. Check out `windows-support` and run these commands one at a time in PowerShell from the repository root. If a command fails, resolve the error before continuing.

```powershell
npm --prefix packages/broker ci --ignore-scripts --no-audit --no-fund
npm --prefix packages/broker run check
npm --prefix packages/broker run pack:check
```

`check` type-checks the TypeScript code, builds the plugins, and runs the unit tests. The tests use local fixtures and require no API key. `pack:check` previews the contents of both plugin packages. If Windows denies permission to create a directory symlink, the affected tests use a directory junction to exercise the same workspace boundary checks.

### Try a separate installation

Use a Codex CLI with plugin marketplace and `/hooks` support. Open a new PowerShell window in the same repository root. Make sure the test directory below is unused before running these commands.

```powershell
$testHome = Join-Path $env:LOCALAPPDATA 'MixAgents\broker-test-codex'
New-Item -ItemType Directory -Path $testHome -ErrorAction Stop | Out-Null
$env:CODEX_HOME = $testHome
codex.exe plugin marketplace add "$PWD"
codex.exe plugin add broker-subagent@broker-subagent --json
codex.exe plugin add broker-hooks@broker-subagent --json
```

Check that both install commands report a plugin name and version. Other windows retain their usual Codex settings when you close this one. The test directory remains on disk. `CODEX_HOME` isolates Codex settings and plugins. Broker routes and runtime data still use [their own default paths](packages/broker/README.md#windows).

**Known limitations** · Some Windows hosts fail to expand `$PLUGIN_ROOT` in hook commands. Even if `/hooks` shows the commands as trusted, verify activation with `$broker-on` and `$broker-status` in a new conversation. If workers repeatedly request approval for read-only commands, inspect the approval log. Check both behaviors separately after installation.

## Quickstart (Linux and SSH hosts)

**1. Prepare every Codex host.** On every Linux host where Codex runs, including remote SSH
hosts, install Node.js 22.19+, Git with SHA-256 repository support (2.34+ recommended), and a current Codex CLI with plugin marketplace and `/hooks`
support. Broker needs no npm package or `npm install`.

**2. Install the stable plugins.** Stable builds come from the GitHub `stable` branch and GitHub Releases.

```bash
codex plugin marketplace add Yanmuzeee/broker-subagent --ref stable
codex plugin add broker-subagent@broker-subagent
codex plugin add broker-hooks@broker-subagent
```

Open `/hooks` in Codex, review the three Broker hook commands
(`UserPromptSubmit`, `PostToolUse`, `Interrupt`), and trust them. Without trusted `broker-hooks`,
Broker cannot be enabled.

**3. Configure a read-only Responses route.** Create `~/.config/mixagents/broker.json`; replace
the placeholder endpoint, provider, and model with your Responses-compatible service:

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
      "maxAccess": "read-only"
    }
  }
}
```

Broker uses the standard Responses wire API (`wire_api = "responses"`); `maxAccess` caps this route
at read-only. Advanced settings: [Broker guide](packages/broker/README.md)
([Chinese](packages/broker/README.zh-CN.md)) and
[example configuration](packages/broker/examples/broker.subagent.json).

**4. Store the API key privately.** Keep actual keys out of `broker.json` and URLs. With the
default config path (no `MIXAGENTS_BROKER_CONFIG` or `XDG_CONFIG_HOME` override), create a
regular, user-owned `~/.config/mixagents/credentials.json` with mode `0600`:

```json
{"WORKER_API_KEY":"<your-api-key>"}
```

Run `chmod 600 ~/.config/mixagents/credentials.json` if needed. Alternatively, inject the same JSON
in `MIXAGENTS_BROKER_CREDENTIALS_JSON` via a launcher or secret manager; it takes precedence over
the file, and inline credentials are rejected.

**5. Opt in per conversation.** Broker is off by default and never enables itself; no global
`AGENTS.md` edit is required. Opt-in is recorded on the host only from explicit user controls:

- `$broker-on` (qualified: `$broker-subagent:broker-on`) enables Broker for this conversation; you can include a task in the same message.
- `$broker-status` (or bare `$broker`; qualified: `$broker-subagent:broker-status` / `$broker-subagent:broker`) checks status.
- `$broker-off` (qualified: `$broker-subagent:broker-off`) stops new dispatches.

Ultra mode always disables Broker. If an explicit on request stays off, confirm
`broker-hooks@broker-subagent` is installed and trusted in `/hooks`.

## Updates, migration, and rollback

Codex automatically checks out updated `stable` snapshots on the next App Server start.
Optionally run `codex plugin marketplace upgrade broker-subagent` to refresh manually; there is
no update timer or guaranteed live switch for an active session. Re-review `/hooks` if the hook
package changes.

For legacy same-name installations only, from a source checkout run
`node packages/broker/scripts/install.mjs --migrate`; it targets the `stable` marketplace. See
[docs/release.md](docs/release.md) for versioning, migration, and rollback details.

## Security and data

Workers send the assignment, supplied context, and files they read to the configured provider,
which bills usage separately. This quickstart uses a read-only route; see [Broker security
notes](packages/broker/SECURITY.md) for permissions, credential handling, redaction, hooks, and
direct delivery.

## Attribution and license

This project is based on `Utopia-V/mixagents`, with its copyright and attribution preserved.
Project code is licensed under the [MIT License](LICENSE); bundled third-party Codex components
remain under Apache-2.0 with their notices preserved.
