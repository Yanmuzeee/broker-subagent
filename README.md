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

在 Codex CLI 的 `/hooks` 中审核 `broker-hooks` 的三条命令（`UserPromptSubmit`、`PostToolUse`、`Interrupt`），仅在用户明确同意后信任。插件安装不代表授权。未信任时无法开启 Broker，钩子包更新后需重新审核。

**3. 为可信供应商配置分角色权限。** 新建路由时推荐显式设置 `"maxAccess": "inherit"`。由 Agent 代装时也使用这项设置，先说明完全权限的影响，尊重用户指定的限制，保留已有路由。

| 子代理角色 | 省略任务 `access` 时的权限 |
|---|---|
| 探索 `explorer`、审查 `reviewer`、调研 `researcher` | 始终只读 |
| 实现 `implementer`、测试 `tester`、调试 `debugger` | 跟随主会话对目标目录的实时权限，**包括完全权限** |

只做调查时，可将整条路由限制为 `read-only`。省略 `maxAccess` 也会保持只读。使用 `inherit` 时，派发任务通常省略 `access`，需要收紧权限时再指定。无法验证主会话授权时不会获得写权限。

在 Linux/SSH 主机上创建 `~/.config/mixagents/broker.json`，在原生 Windows 上创建 `%APPDATA%\MixAgents\broker.json`。将地址、模型名和自定义 provider 标识换成你的 Responses 兼容服务配置。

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
      "maxAccess": "inherit"
    }
  }
}
```

Broker 使用标准 Responses 接口（`wire_api = "responses"`）。原生 Windows 的 worker 状态和历史默认位于 `%LOCALAPPDATA%\MixAgents\Broker`（可用 `MIXAGENTS_BROKER_DATA_DIR` 或 `dataDir` 覆盖）。更多配置见 [Broker 使用说明](packages/broker/README.zh-CN.md)（[English](packages/broker/README.md)）和 [配置示例](packages/broker/examples/broker.subagent.json)。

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

**5. 核验安装。** 等正在运行的任务结束后重连。在实际使用的桌面端、CLI 或 SSH 远端分别发送 `$broker status`。展开工具结果，核对默认路由的模型、`available: true` 和 `maxAccess: "inherit"`（或你指定的上限）。代装 Agent 应调用 `routes` 并报告这些值，无法核验的客户端要标明。状态检查不调用供应商，也不证明写入已成功。用户开启后，首次派发时查看返回的 `role` 和 `sandbox` 确认实际权限。

**6. 按对话开启。** 试试发送 `$broker-on 请并行梳理这个项目的入口和测试结构`。Broker 在每个对话中默认关闭，无需修改全局 `AGENTS.md`。只有用户能显式开启。

- `$broker-on`（完整写法：`$broker-subagent:broker-on`）：为当前对话开启 Broker，可在同一条消息中附带任务。
- `$broker-status`（或单独发送 `$broker`；完整写法：`$broker-subagent:broker-status` / `$broker-subagent:broker`）：查询状态。
- `$broker-off`（完整写法 `$broker-subagent:broker-off`）关闭本对话的 Broker。
- **工作中直接引导**时，发送 `broker on` 让主模型重新规划当前任务，主动派发适合并行的部分。发送 `broker off` 让程序停止本对话的子代理，主模型核对已完成的工作后独立继续。
- **空闲时**单发开关只切换状态，不会启动或恢复任务。带上任务则按新状态继续处理。更新到 `broker-hooks` 0.1.3 后请在 `/hooks` 重新审核三条命令。
- 主会话轮次确认失败或中断时，Broker 取消该轮次的子代理。暂时无法核实状态时，只暂停新派发。详见[主会话失败状态](packages/broker/README.zh-CN.md#主会话失败状态)。

Ultra 下普通消息默认静默，使用 Codex 原生协作。可显式查状态、收取旧任务结果或停止旧任务。切回普通模式后恢复此前的开关偏好。若看到 `hook_unconfirmed`，本轮开关未得到钩子确认。请检查 `/hooks`，并按[旧对话验证步骤](docs/release.md#旧对话验证)重新加载。

### Windows 限制与排查

Windows 子代理使用独立的 Codex 目录，在受支持的系统上优先使用 MXC 沙箱。若 Codex 无法在沙箱中执行命令，即使是普通文件读取也可能需要审批。详见[沙箱说明](packages/broker/SECURITY.md)。

- `$broker status` 显示 `missingEnvironment` 时，请检查启动 Codex 的进程是否收到凭据。若 PowerShell 拦截 npm 的 `codex.ps1`，可使用 `codex.cmd`。
- 无法启动子代理时，检查 Node.js 和 Codex 是否在 `PATH` 中。使用自定义启动脚本时，可将 `MIXAGENTS_BROKER_CODEX_BIN` 设为 `codex.exe` 的完整路径。
- 若 Codex 只授予只读权限，Broker 会在发送写入任务前拒绝派发。可先派发只读调查。需要写入时，请使用支持工作区写入的沙箱或 Linux 主机。
- Windows 上的 `parentDelivery: "fallback"` 属于正常状态。主会话通过 `wait_agent` 和 `read_report` 收取报告。交互式审批要求客户端支持 MCP elicitation，无法询问时请求会被拒绝。
- Windows 桌面端通过 SSH 连接 Linux 时，按远端 Linux 的配置运行，仍可使用原生主会话直投。

## 更新、迁移与回滚

Codex 在 App Server 启动时可以自动检查并更新 `stable` 快照。也可手动执行 `codex plugin marketplace upgrade broker-subagent` 刷新；没有定时更新，也不保证正在运行的会话即时切换。每次更新 `broker-hooks` 后，请在包括 Linux、SSH 主机和 Windows 在内的所有系统上重新审核 `/hooks`。

仅旧的同名安装需要迁移：在源码检出中执行 `node packages/broker/scripts/install.mjs --migrate`，该模式的目标是 `stable` marketplace。版本、迁移和回滚细节见 [docs/release.md](docs/release.md)。

## 安全与数据

即使只读，子代理也会把任务、提供的上下文及其读取的文件发送到所配置的供应商，计费由该供应商决定。权限、凭据处理、脱敏、钩子和直投说明见 [Broker 安全说明](packages/broker/SECURITY.md)。

## 归属与许可

本项目基于 `Utopia-V/mixagents`，并保留其版权与署名。项目代码采用 [MIT License](LICENSE)；随包分发的第三方 Codex 组件保留 Apache-2.0 许可及其声明。
