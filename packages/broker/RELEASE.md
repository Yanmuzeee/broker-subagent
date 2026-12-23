## 原生 Windows 支持

**从旧版升级后，请在每台运行 Codex 的主机上打开 `/hooks`，重新审核 `broker-hooks` 0.1.1 的三条命令。** Linux 和 macOS 上也需要重新审核。安装程序不会代替你授信。

- 修复 PowerShell 和 CMD 下对话开关、进度提醒和手动停止找不到脚本的问题。Linux 继续使用原命令。
- 改进 npm 安装的 Codex 可执行文件定位，兼容带 UTF-8 BOM 的路由文件，并按 Windows 规则匹配凭据变量名。
- Windows 的重要消息和最终结果经 MCP 收取，仍可用 `read_report` 读取全文。主会话原生直投仅在 Linux 可用。
- Windows 上若没有可用沙箱，文件读取可能需要审批。若 Codex 只授予只读权限，写入任务会在推理前被拦截。
- 新增原生 Windows 持续集成，覆盖两个命令行环境、插件安装、实际派发、审批和停止。模型响应由本地模拟服务提供。

感谢 [@Jarvisyan](https://github.com/Yanmuzeee/broker-subagent/pull/1) 提供的 Windows 目录链接和路径断言修复。

## Codex

After upgrading, review the three commands in **broker-hooks 0.1.1** in `/hooks` on **all** platforms. Windows now has dedicated PowerShell and CMD entry points. Use `MIXAGENTS_BROKER_CREDENTIALS_JSON` for native Windows credentials. Reports arrive through MCP there. Native parent mail remains Linux-only.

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
