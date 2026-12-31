# broker-hooks

Install alongside `broker-subagent`. Review the three commands in Codex with `/hooks` before use.

- `UserPromptSubmit` remembers a hashed turn ID even while off. Steer with `broker on` to replan ongoing work or `broker off` to signal this chat's workers to stop and continue solo. Idle switches alone only change state.
  For ordinary messages the hook checks only the current thread's indexed reasoning effort, read-only, to omit hints on Ultra. This never authorizes work.
- `PostToolUse` watches for a local team notification after Broker calls.
- `Interrupt` signals the worker group for the stopped conversation.

The hooks use per-user local files. They do not send network requests, store message bodies, start workers or load code from the core plugin. If this package changes, review its new contents before trusting the hooks again.

On native Windows, Codex selects the matching `commandWindows` entry. Its fixed Node command reads the plugin root from the environment and loads the same file as on Linux, without interpolating a path into PowerShell or cmd.exe.
