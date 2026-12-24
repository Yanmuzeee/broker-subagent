[English](README.en.md)

# broker-subagent

Broker 让主会话继续使用你在 Codex 里选择的模型，把探索、实现和测试并行交给其他供应商的模型。你可以继续用官方账号登录，单独为子代理配置自己的网关。主会话负责关键决策和最终验收。

**当前支持 Codex。** 核心插件管理工作线程和四个快捷入口，独立的钩子插件负责对话开关、通知和手动停止。两者可以分别更新。

调度、依赖、交付和图片复用模块可供后续集成共享。Claude Code、DSH 和 WorkBuddy 尚未接入。见[集成边界](docs/integrations.md)。

## 快速开始（Linux、SSH 与原生 Windows）

**1. 准备每台 Codex 主机。** 在每台运行 Codex 的 Linux 或原生 Windows 主机上（含远程 SSH 主机）安装 Node.js 22.19+、支持 SHA-256 仓库的 Git（建议 2.34+），以及支持插件市场和 `/hooks` 的当前版本 Codex CLI。使用 SSH 时，在远端执行。Broker 本身不需要 npm 包或 `npm install`。

**2. 安装稳定版插件。** 稳定版由 GitHub `stable` 分支和 GitHub Releases 发布。Linux、SSH 主机和原生 Windows（PowerShell）使用相同的市场命令：

```bash
codex plugin marketplace add Yanmuzeee/broker-subagent --ref stable
codex plugin add broker-subagent@broker-subagent
codex plugin add broker-hooks@broker-subagent
```

在 Codex CLI 中打开 `/hooks`，审核并信任 Broker 的 3 条 hook 命令（`UserPromptSubmit`、`PostToolUse`、`Interrupt`）。未信任 `broker-hooks` 时，Broker 无法开启。每次升级 `broker-hooks` 后，请在包括 Linux、SSH 主机和 Windows 在内的所有系统上重新审核这 3 条命令。

**3. 配置只读 Responses 路由。** 在 Linux/SSH 主机上创建 `~/.config/mixagents/broker.json`，在原生 Windows 上创建 `%APPDATA%\MixAgents\broker.json`。将示例中的地址和模型名换成你的 Responses 兼容服务。请使用自定义的 provider 标识。

```json
{
  "defaultRoute": "worker",
  "routes": {
    "worker": {
      "description": "默认 worker 模型",
      "provider": "worker_provider",
      "model": "worker-model",
      "baseUrl": "https://api.example.com/v1",
      "envKey": "WORKER_API_KEY",
      "maxAccess": "read-only"
    }
  }
}
```

Broker 使用标准 Responses wire API（`wire_api = "responses"`），`maxAccess` 将本路由上限设为只读。原生 Windows 的 worker 状态和历史默认位于 `%LOCALAPPDATA%\MixAgents\Broker`（可用 `MIXAGENTS_BROKER_DATA_DIR` 或 `dataDir` 覆盖）。更多配置见 [Broker 使用说明](packages/broker/README.zh-CN.md)（[English](packages/broker/README.md)）和 [配置示例](packages/broker/examples/broker.subagent.json)。

**4. 私密保存 API key。** 不要把实际密钥写入 `broker.json` 或 URL。

在 Linux/SSH 上，使用默认配置路径（未设置 `MIXAGENTS_BROKER_CONFIG` 或 `XDG_CONFIG_HOME` 覆盖）时，创建仅当前用户所有的普通文件 `~/.config/mixagents/credentials.json`，权限设为 `0600`：

```json
{"WORKER_API_KEY":"<your-api-key>"}
```

必要时执行 `chmod 600 ~/.config/mixagents/credentials.json`。也可以通过启动器或密钥管理器在 `MIXAGENTS_BROKER_CREDENTIALS_JSON` 中注入相同 JSON；它优先于凭据文件，内联凭据会被拒绝。

Windows 不会自动读取 `credentials.json`。请通过 Codex 启动器/用户环境或 PowerShell 会话提供 `MIXAGENTS_BROKER_CREDENTIALS_JSON`。下面的会话示例使用安全输入，不把密钥放进命令历史，并在 Codex 退出后恢复原有的进程变量：

```powershell
$previous = $env:MIXAGENTS_BROKER_CREDENTIALS_JSON
$secure = Read-Host "Worker API key" -AsSecureString
$env:MIXAGENTS_BROKER_CREDENTIALS_JSON = @{
  WORKER_API_KEY = ([System.Net.NetworkCredential]::new('', $secure)).Password
} | ConvertTo-Json -Compress
try { codex } finally {
  $env:MIXAGENTS_BROKER_CREDENTIALS_JSON = $previous
  $secure.Dispose()
  Remove-Variable previous, secure
}
```

在一个 PowerShell 窗口中设置的变量只对从该窗口启动的进程生效，不会传给其他终端，也不会传给已运行的 Codex Desktop。若使用 Codex Desktop，请在启动器或用户环境中设置 `MIXAGENTS_BROKER_CREDENTIALS_JSON`，修改后重启 Desktop。不要把密钥写入 `broker.json`、URL、命令行参数或 shell 历史。

**5. 按对话开启。** 如果安装时 Codex 已打开，先重新连接以加载配置。试试发送 `$broker-on 请并行梳理这个项目的入口和测试结构`。 Broker 在每个对话中默认关闭，不会自行开启；无需修改全局 `AGENTS.md`。开启必须由用户显式发起，并由宿主记录：

- `$broker-on`（完整写法：`$broker-subagent:broker-on`）：为当前对话开启 Broker，可在同一条消息中附带任务。
- `$broker-status`（或单独发送 `$broker`；完整写法：`$broker-subagent:broker-status` / `$broker-subagent:broker`）：查询状态。
- `$broker-off`（完整写法：`$broker-subagent:broker-off`）：停止新的派发。
- 主会话回合失败或被中断时，Broker 只在确认回合状态或确认状态通道丢失后取消该回合的 worker；条件和隐私限制见[主会话失败状态](packages/broker/README.zh-CN.md#主会话失败状态)。

Ultra 模式始终停用 Broker。若显式开启后仍为关闭，请确认 `broker-hooks@broker-subagent` 已安装且已在 `/hooks` 中信任。

### Windows 限制与排查

Windows 子代理使用独立的 Codex 目录，在受支持的系统上优先使用 MXC 沙箱。若 Codex 无法在沙箱中执行命令，即使是普通文件读取也可能需要审批。详见[沙箱说明](packages/broker/SECURITY.md)。

- `$broker status` 显示 `missingEnvironment` 时，请检查启动 Codex 的进程是否收到凭据。若 PowerShell 拦截 npm 的 `codex.ps1`，可使用 `codex.cmd`。
- 无法启动子代理时，检查 Node.js 和 Codex 是否在 `PATH` 中。使用自定义启动脚本时，可将 `MIXAGENTS_BROKER_CODEX_BIN` 设为 `codex.exe` 的完整路径。
- 若 Codex 只授予只读权限，Broker 会在发送写入任务前拒绝派发。可先派发只读调查。需要写入时，请使用支持工作区写入的沙箱或 Linux 主机。
- Windows 上的 `parentDelivery: "fallback"` 属于正常状态。主会话通过 `wait_agent` 和 `read_report` 收取报告。交互式审批要求客户端支持 MCP elicitation，无法询问时请求会被拒绝。
- Windows 桌面端通过 SSH 连接 Linux 时，按远端 Linux 的配置运行，仍可使用原生主会话直投。

想让子代理写代码时，可将 `maxAccess` 调成 `workspace-write` 并核对主会话权限。

## 更新、迁移与回滚

Codex 在 App Server 启动时可以自动检查并更新 `stable` 快照。也可手动执行 `codex plugin marketplace upgrade broker-subagent` 刷新；没有定时更新，也不保证正在运行的会话即时切换。每次更新 `broker-hooks` 后，请在包括 Linux、SSH 主机和 Windows 在内的所有系统上重新审核 `/hooks`。

仅旧的同名安装需要迁移：在源码检出中执行 `node packages/broker/scripts/install.mjs --migrate`，该模式的目标是 `stable` marketplace。版本、迁移和回滚细节见 [docs/release.md](docs/release.md)。

## 安全与数据

worker 会把任务、提供的上下文及其读取的文件发送到所配置的供应商，计费由该供应商决定。本快速开始使用只读路由；权限、凭据处理、脱敏、hooks 和直投说明见 [Broker 安全说明](packages/broker/SECURITY.md)。

## 归属与许可

本项目基于 `Utopia-V/mixagents`，并保留其版权与署名。项目代码采用 [MIT License](LICENSE)；随包分发的第三方 Codex 组件保留 Apache-2.0 许可及其声明。
