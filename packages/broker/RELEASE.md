## 修复主对话仍在运行时误停子代理的问题

- 暂时查不到主对话状态时，已运行的子代理继续工作，新派发等待。状态恢复后同一轮即可继续派发。
- 跨进程查询返回中断但缺少结束时间时，Broker 会核实本地轮次记录。
- 手动停止、工作中关闭 Broker 和确定的主对话失败仍会取消相关工作。已停止的任务不会自动重启。

沿用 `broker-hooks` 0.1.2，无须重新信任已审核的同版本钩子。

## Codex

Broker 0.2.27 keeps active workers running through status outages. New starts wait for confirmation of the same turn. An interruption without an end time needs corroboration. Manual stops, mid-turn off and confirmed failures still cancel work. Recovery never replays stopped tasks. The hooks package is unchanged at 0.1.2.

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
