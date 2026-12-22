# broker-hooks

Install alongside `broker-subagent`. Review the three commands in Codex with `/hooks` before use.

- `UserPromptSubmit` handles explicit conversation controls, including commands sent with a task.
- `PostToolUse` watches for a local team notification after Broker calls.
- `Interrupt` signals the worker group for the stopped conversation.

The hooks use per-user local files. They do not send network requests, store message bodies, start workers or load code from the core plugin. If this package changes, review its new contents before trusting the hooks again.
