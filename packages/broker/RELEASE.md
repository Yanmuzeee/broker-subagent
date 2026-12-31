## Ultra 下默认静默，保留旧任务收尾

- 检测到 Ultra 时，普通消息和中途追加都不再注入 Broker 派发提示。显式开关和状态查询仍可用。
- 可收取旧报告或停止子代理。新派发、追加工作和放行依赖仍受实时权限检查。切回普通模式保留原开关偏好。
- Codex 可能继续显示缓存的工具。开关钩子只读查询当前对话的思考强度。索引不可用时仍可能看到提示。

升级后请在 `/hooks` 重新审核 `broker-hooks` 0.1.3 的原有三条命令。

## Codex

Broker 0.2.28 skips routine delegation reminders on Ultra while keeping explicit controls, prior reports and worker cancellation available. Codex can still display cached tools. The submission hook checks only the current thread's indexed effort, read-only. Live host metadata still controls dispatch. Review the three existing commands in `/hooks` after upgrading to `broker-hooks` 0.1.3.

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
