## 主会话异常停止保护

- 主模型请求失败或网络重试耗尽后，Broker 会中断该轮次的子代理并取消排队任务和追问。恢复对话后由主模型明确续派。
- 自动重试期间和正常完成后，子代理继续工作。保留标记为 `keepBackground` 的后台终端。
- 已建立的本地状态通道失联后，暂停派发并等待 30 秒。持续失联则取消。仅 SSH 或桌面界面断开不会触发取消。

`broker-hooks` 沿用 0.1.1。从 0.2.22 或更早版本升级时，请在 `/hooks` 重新审核三个钩子。

## Codex

Broker 0.2.24 cancels work on terminal controller failure, interruption or 30 seconds of sustained loss of a previously verified status channel. Retries, normal completion and explicitly retained terminals are preserved. Work never restarts automatically. See [details and limitations](https://github.com/Yanmuzeee/broker-subagent/blob/main/packages/broker/README.md#parent-failure-status).

Hook package 0.1.1 is unchanged from 0.2.23. Upgrading from 0.2.22 or earlier requires a new review in `/hooks`.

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
