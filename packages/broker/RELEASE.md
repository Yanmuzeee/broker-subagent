## 工作中直接引导切换

- `broker on` 提示主模型重新规划本轮剩余工作，主动派发可并行的部分。
- `broker off` 自动停止本对话的子代理并取消排队任务和追问。主模型确认停止、检查已有改动后独立继续。
- 空闲时单发开关只切换状态，不会恢复旧任务。已写入的文件和明确要求保留的后台终端会保留。

**升级后须在 `/hooks` 重新审核 `broker-hooks` 0.1.2 的三条命令。** 不新增钩子。关闭时也会记录当前轮次的摘要，不存储消息正文。

## Codex

Broker 0.2.26 supports direct mid-turn switching. Steer with `broker on` to ask the controller to replan and delegate remaining work. Steer with `broker off` to interrupt this chat’s workers, cancel pending jobs and let the controller verify partial work and continue solo. Idle switches never restart tasks. Provider cancellation is best effort.

Review all three commands in `/hooks` on every platform after upgrading to `broker-hooks` 0.1.2. The hook keeps the current turn hash even when disabled. It stores no prompt text.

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
