# 安装、迁移与发布

## 用户

完整安装步骤见[首页](../README.md)。在实际运行 Codex 的每个用户环境中安装。Linux/SSH 流程不变；原生 Windows 使用同一 Git 市场和 `codex` 插件命令，不需要 WSL。SSH 工作区在远端安装。两个插件共用一个 Git 市场，Codex App Server 启动时可检查更新。没有常驻检查程序、计划任务或自动信任。

从 [GitHub Releases](https://github.com/Yanmuzeee/broker-subagent/releases) 下载 `install.mjs` 和 `SHA256SUMS`，按平台核对后运行。脚本只依赖 Node.js 22.19+、支持 SHA-256 仓库的 Git 和当前 Codex CLI。它不会创建账户、写入模型密钥、修改全局提示词或重启进程。

Linux / SSH：

```sh
grep '  install.mjs$' SHA256SUMS | sha256sum --check
node install.mjs
```

Windows PowerShell：

```powershell
$entry = (Get-Content .\SHA256SUMS | Where-Object { $_ -match '  install\.mjs$' }) -split '\s+'
if (-not $entry) { throw 'install.mjs not listed in SHA256SUMS' }
if ((Get-FileHash .\install.mjs -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry[0]) {
  throw 'install.mjs SHA-256 mismatch'
}
node .\install.mjs
```

Windows 安装脚本直接启动原生 `codex.exe`，能识别 npm 安装路径。若使用自定义包装脚本，将 `MIXAGENTS_BROKER_CODEX_BIN` 设为 `codex.exe` 的绝对路径。也可以从源码根目录运行 `node packages/broker/scripts/install.mjs`。会话开关和凭据配置见[首页](../README.md)。

### 迁移旧的本地市场

先让当前任务和子代理完成。在 `codex plugin marketplace list --json` 中核对同名市场来源，保留原本地发布目录用于恢复。执行 `node install.mjs --migrate` 将同名市场切换至 Git 的 `stable` 分支。脚本先用临时 Codex 目录试装，然后通过原生命令移除市场注册并重新安装两个插件。若试装失败，原注册不变。若正式安装失败，检查报错及当前市场来源，必要时使用下方本地恢复方式。迁移不适用于组织管理的市场。

旧版 0.2.18 至 0.2.20 单独复制到 `~/.agents/skills` 的四个快捷技能，仅在内容完全匹配时移至同级备份目录。保留自定义副本，以免覆盖用户改动。若仍有重复入口，请核对自定义副本。更早的 `codex-broker-subagent` 或 `mixagents` 市场由用户自行确认停用，避免同时加载两个名为 `broker` 的 MCP 服务。

在 `/hooks` 中核对并信任 `broker-hooks` 的提交、通知和停止命令。原单包的钩子授权不会转移。0.2.29 沿用 `broker-hooks` 0.1.3。仅在钩子包发生变更时需要重新审核。既有配置、密钥与会话状态路径继续兼容。老版本的全局 Broker 提示段可按需自行移除，新安装无须写入 AGENTS.md。

### 旧对话验证

在原对话发送 `$broker status`，核对实际版本及 `blockedBy`。若为 `hook_unconfirmed`，先核验三条钩子是否已获授权，再让承载对话的 Codex 进程重新加载配置。另一个进程写入的信任记录可能尚未在当前对话生效。不要手动修改会话标记或循环查询。

管理端可通过目标 App Server 的 `config/batchWrite` 传入空的 `edits` 和 `reloadUserConfig: true`。这会重新加载该进程的用户配置。若有在执行的子代理或待审批操作，先等它们完成。无法重载时，等任务结束后重连并继续原对话。

在隔离对话中实际验证开启、关闭和手动停止。停止测试只使用专用测试任务，核对运行中和排队数量归零，确认没有自动重放。

### 更新与回退

- 手动更新可用 `codex plugin marketplace upgrade broker-subagent` 或 `node install.mjs --update`。
- 查看安装版本用 `codex plugin list --marketplace broker-subagent --json`。核对实际运行版本用 `$broker status`。已打开的进程可能沿用旧连接，待任务结束后重连或重启 App Server，继续原对话即可。
- 使用最新的安装脚本。回退到已发布的构建可用 `node install.mjs --migrate --ref dist-v0.2.21`，换成目标版本号。固定标签期间不跟随最新版本。用 `node install.mjs --migrate` 返回 stable。源码标签 `codex-vX.Y.Z` 不包含运行产物。
- 离线恢复可解压同版本的 `*-marketplace.tar.gz` 到长期保留的新目录，执行 `node install.mjs --migrate --local /absolute/path/to/directory`（Windows 使用 `--local D:\path\to\directory`）。本地市场不会自动跟随 Git。
- 卸载时分别运行 `codex plugin remove broker-subagent@broker-subagent`、`codex plugin remove broker-hooks@broker-subagent` 和 `codex plugin marketplace remove broker-subagent`。凭据与历史由用户保管。

## 维护者

`main` 存放源码。当前只发布 Codex 集成。修改核心时同步更新两个 npm 清单、锁文件和 Codex 清单中的版本。钩子包独立版本，禁止在同一版本中替换内容。变更钩子时检查完整差异，更新钩子版本后在 `packages/broker` 运行 `npm run release -- --record-hooks`，提交核对过的 `hooks.lock.json`。包内保留 MIT 及适用的 Apache、ws 许可。

完成[贡献指南](../.github/CONTRIBUTING.md)中的检查，在已核验的源码提交上创建 `codex-vX.Y.Z` 标签并推送。GitHub Actions 校验标签、构建、执行离线和真实 Codex 测试，并从打包文件生成可安装市场。发布作业更新 `stable`，创建对应的 `dist-vX.Y.Z` 和 GitHub Release。仅发布作业需要写权限。禁止直接修改 stable 或移动已发布标签。仓库维护者应保护发布分支与标签。
