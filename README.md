**简体中文** · [English](README.en.md)

# broker-subagent

Broker 让主会话继续使用你在 Codex 里选择的模型，把探索、实现和测试并行交给其他供应商的模型。你可以继续用官方账号登录，单独为子代理配置自己的网关。主会话负责关键决策和最终验收。

**当前支持 Codex。** 核心插件管理工作线程和四个快捷入口，独立的钩子插件负责对话开关、通知和手动停止。两者可以分别更新。

调度、依赖、交付和图片复用模块可供后续集成共享。Claude Code、DSH 和 WorkBuddy 尚未接入。见[集成边界](docs/integrations.md)。

## Windows

**开发预览** · `windows-support` 分支可在 Windows 上从源码构建和测试。下面的步骤会安装两个插件到独立的 Codex 测试目录。日常使用前还需验证会话开关和子代理命令审批。

### 从源码构建

准备 Node.js 22.19 或更高版本、npm 和 Git。检出 `windows-support` 分支，在仓库根目录打开 PowerShell 并依次运行以下命令。任一步出错时，先检查报错再继续。

```powershell
npm --prefix packages/broker ci --ignore-scripts --no-audit --no-fund
npm --prefix packages/broker run check
npm --prefix packages/broker run pack:check
```

`check` 会检查 TypeScript 类型、构建插件并运行单元测试。测试使用本地模拟服务，无需 API 密钥。`pack:check` 会预览两个插件的打包内容。若 Windows 拒绝创建目录符号链接，相关测试会改用目录联接（junction），继续检查工作区边界。

### 在独立目录试装

使用支持插件市场和 `/hooks` 的 Codex CLI。在新的 PowerShell 窗口中进入同一仓库根目录，确认下方测试目录尚未使用，再运行以下命令。

```powershell
$testHome = Join-Path $env:LOCALAPPDATA 'MixAgents\broker-test-codex'
New-Item -ItemType Directory -Path $testHome -ErrorAction Stop | Out-Null
$env:CODEX_HOME = $testHome
codex.exe plugin marketplace add "$PWD"
codex.exe plugin add broker-subagent@broker-subagent --json
codex.exe plugin add broker-hooks@broker-subagent --json
```

确认两条安装命令都返回了插件名称和版本。关闭这个窗口后，其他窗口仍使用原来的 Codex 配置。测试目录会保留。`CODEX_HOME` 仅隔离 Codex 的配置和插件，Broker 的路由与运行数据仍使用[各自的默认路径](packages/broker/README.zh-CN.md#windows)。

**已知限制** · 部分 Windows 环境无法在钩子命令中展开 `$PLUGIN_ROOT`。如果 `/hooks` 显示已信任，仍需在新对话中用 `$broker-on` 和 `$broker-status` 确认开关生效。子代理若反复请求执行只读命令，请检查命令审批记录。安装成功本身无法验证这两项行为。

## 快速开始（Linux 与 SSH 主机）

**1. 准备每台 Codex 主机。** 在每台运行 Codex 的 Linux 主机上安装 Node.js 22.19+、支持 SHA-256 仓库的 Git（建议 2.34+），以及支持插件市场和 `/hooks` 的当前版本 Codex CLI。使用 SSH 时，在远端执行。Broker 本身不需要 npm 包或 `npm install`。

**2. 安装稳定版插件。** 稳定版由 GitHub `stable` 分支和 GitHub Releases 发布。

```bash
codex plugin marketplace add Yanmuzeee/broker-subagent --ref stable
codex plugin add broker-subagent@broker-subagent
codex plugin add broker-hooks@broker-subagent
```

在 Codex CLI 中打开 `/hooks`，审核并信任 Broker 的 3 条 hook 命令（`UserPromptSubmit`、`PostToolUse`、`Interrupt`）。未信任 `broker-hooks` 时，Broker 无法开启。

**3. 配置只读 Responses 路由。** 创建 `~/.config/mixagents/broker.json`。将示例中的地址和模型名换成你的 Responses 兼容服务。请使用自定义的 provider 标识。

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

Broker 使用标准 Responses wire API（`wire_api = "responses"`），`maxAccess` 将本路由上限设为只读。更多配置见 [Broker 使用说明](packages/broker/README.zh-CN.md)（[English](packages/broker/README.md)）和 [配置示例](packages/broker/examples/broker.subagent.json)。

**4. 私密保存 API key。** 不要把实际密钥写入 `broker.json` 或 URL。使用默认配置路径（未设置 `MIXAGENTS_BROKER_CONFIG` 或 `XDG_CONFIG_HOME` 覆盖）时，创建仅当前用户所有的普通文件 `~/.config/mixagents/credentials.json`，权限设为 `0600`：

```json
{"WORKER_API_KEY":"<your-api-key>"}
```

必要时执行 `chmod 600 ~/.config/mixagents/credentials.json`。也可以通过启动器或密钥管理器在 `MIXAGENTS_BROKER_CREDENTIALS_JSON` 中注入相同 JSON；它优先于凭据文件，内联凭据会被拒绝。

**5. 按对话开启。** 如果安装时 Codex 已打开，先重新连接以加载配置。试试发送 `$broker-on 请并行梳理这个项目的入口和测试结构`。 Broker 在每个对话中默认关闭，不会自行开启；无需修改全局 `AGENTS.md`。开启必须由用户显式发起，并由宿主记录：

- `$broker-on`（完整写法：`$broker-subagent:broker-on`）：为当前对话开启 Broker，可在同一条消息中附带任务。
- `$broker-status`（或单独发送 `$broker`；完整写法：`$broker-subagent:broker-status` / `$broker-subagent:broker`）：查询状态。
- `$broker-off`（完整写法：`$broker-subagent:broker-off`）：停止新的派发。

Ultra 模式始终停用 Broker。若显式开启后仍为关闭，请确认 `broker-hooks@broker-subagent` 已安装且已在 `/hooks` 中信任。

想让子代理写代码时，可将 `maxAccess` 调成 `workspace-write` 并核对主会话权限。

## 更新、迁移与回滚

Codex 在 App Server 启动时可以自动检查并更新 `stable` 快照。也可手动执行 `codex plugin marketplace upgrade broker-subagent` 刷新；没有定时更新，也不保证正在运行的会话即时切换。若 hooks 插件有变化，请在 `/hooks` 中重新审核。

仅旧的同名安装需要迁移：在源码检出中执行 `node packages/broker/scripts/install.mjs --migrate`，该模式的目标是 `stable` marketplace。版本、迁移和回滚细节见 [docs/release.md](docs/release.md)。

## 安全与数据

worker 会把任务、提供的上下文及其读取的文件发送到所配置的供应商，计费由该供应商决定。本快速开始使用只读路由；权限、凭据处理、脱敏、hooks 和直投说明见 [Broker 安全说明](packages/broker/SECURITY.md)。

## 归属与许可

本项目基于 `Utopia-V/mixagents`，并保留其版权与署名。项目代码采用 [MIT License](LICENSE)；随包分发的第三方 Codex 组件保留 Apache-2.0 许可及其声明。
