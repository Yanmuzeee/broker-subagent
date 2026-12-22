# broker-subagent

This plugin connects Codex to separate worker models through a local MCP server. Install `broker-hooks` from the same marketplace and review its three commands in `/hooks`. Use Git and Node.js 22.19 or newer on the Codex host.

Configure worker routes in `~/.config/mixagents/broker.json` on Linux. Keep API keys outside the plugin. Workers see the task and files they read. Choose a trusted provider and review the route permission ceiling.

Start with `$broker status`. Use `$broker on` or `$broker-on` with a task. Use `$broker off` or `$broker-off` to stop new dispatches. Each chat starts off. Ultra suspends Broker. Manually stopping a turn signals its workers to stop, and resuming a chat never replays work automatically.
