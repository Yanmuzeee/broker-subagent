## 旧对话开关诊断与恢复

- 当前轮次没有收到开关钩子的确认时，状态开头会显示 `hook_unconfirmed` 和恢复提示。正常关闭与钩子未生效可以直接区分。
- 在原对话中检查实际加载的版本。已授权的钩子仍未生效时，在承载该对话的 Codex 进程重新加载配置。详见[旧对话验证](https://github.com/Yanmuzeee/broker-subagent/blob/main/docs/release.md#旧对话验证)。
- 沿用 `broker-hooks` 0.1.3。新增真实 Codex 回归测试，覆盖旧对话的开关恢复、运行中重载和手动停止。

## Codex

Broker 0.2.29 reports missing per-turn switch confirmation separately from a verified off state. Check hook trust and reload the live host configuration before retrying. Existing hooks remain at 0.1.3.

Install the prebuilt Git marketplace on each Codex host.

```sh
codex plugin marketplace add Yanmuzeee/broker-subagent --ref stable
codex plugin add broker-subagent@broker-subagent
codex plugin add broker-hooks@broker-subagent
```

Review the three commands from **broker-hooks** in `/hooks`. Configure the worker provider and credentials locally. Broker starts off in each conversation. Try `$broker status` and `$broker on`.

To refresh an existing installation, run `codex plugin marketplace upgrade broker-subagent`. Reconnect after ongoing work finishes.

[Setup](https://github.com/Yanmuzeee/broker-subagent#readme) · [Migration and rollback](https://github.com/Yanmuzeee/broker-subagent/blob/main/docs/release.md)

For offline installation, use the marketplace archive. The source archives below require a build.
