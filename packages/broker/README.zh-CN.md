[English](README.md) · [安全说明](SECURITY.md) · [设计说明（英文）](docs/design.md)

# broker-subagent

broker-subagent（Broker）让 Codex 对话保持当前供应商，同时把子任务交给其他已配置供应商上的 worker。每条 route（路由）固定一个供应商、模型和网关地址。名为 `broker` 的本地 STDIO MCP server 按路由和权限在独立的 Codex App Server 进程中管理工作线程。Codex 原生子代理行为不变。

安装、迁移和发布步骤请见仓库根目录 README（[English](../../README.en.md) · [简体中文](../../README.md)）。本文档说明插件、配置、行为、模式、限制和安全。

## 插件与技能

`broker-subagent` marketplace 提供两个插件：

- **`broker-subagent@broker-subagent`**（核心）：包含 MCP server，以及 `$broker`、`$broker-on`、`$broker-off`、`$broker-status` 四个 Skill。
- **`broker-hooks@broker-subagent`**（独立版本，含 3 个自包含的 hook 命令）：`UserPromptSubmit` 处理用户显式发出的每个对话的 on/off/status 开关并记录 opt-in；`PostToolUse` 在 `spawn_agent`、`send` 或 `wait_agent` 后发出异步提醒；`Interrupt` 在手动停止当前主会话回合时中断本对话的 worker，并取消排队任务和追问。请在 `/hooks` 中审核这三条命令，仅在用户明确授权后信任。`broker-hooks` 更新后需重新审核。

只有 `UserPromptSubmit` hook 会记录 opt-in；缺少或未信任 `broker-hooks` 时，开启请求无法生效。如果禁用 `PostToolUse`，仍可通过 `wait_agent` 和 `read_report` 获取待处理消息。显式开启后仍保持关闭时，请确认 `broker-hooks@broker-subagent` 已安装并受信任。

**不需要修改全局 `AGENTS.md`。** 每个对话默认关闭 Broker，请通过下面的开关在单个对话中显式开启。`examples/codex-delegation.md` 只是一份可选的按对话策略示例。

## 快速开始

Broker 默认从 `~/.config/mixagents/broker.json`（Linux/macOS，或 `$XDG_CONFIG_HOME/mixagents/broker.json`）、`%APPDATA%\MixAgents\broker.json`（Windows）或 `MIXAGENTS_BROKER_CONFIG` 指定的路径读取配置。路由 ID、供应商 ID 和模型名由你自行选择；`examples/broker.subagent.json` 中的 `gpt-subagent` 仅作示例。

为可信供应商新建路由时，建议显式设置 `"maxAccess": "inherit"`。子代理可继承完全权限。即使只读，也能向供应商发送文件内容。省略 `maxAccess` 默认为 `read-only`，升级会保留现有设置。

```json
{
  "defaultRoute": "worker",
  "maxConcurrentAgents": 12,
  "routes": {
    "worker": {
      "description": "Cross-provider coding worker",
      "provider": "worker_gateway",
      "providerName": "Worker Gateway",
      "model": "worker-model",
      "baseUrl": "https://gateway.example/v1",
      "envKey": "WORKER_API_KEY",
      "contextWindow": 200000,
      "maxOutputTokens": 32000,
      "useWorkerCatalog": true,
      "reasoningEffort": "high",
      "maxAccess": "inherit"
    }
  }
}
```

route 必填字段为 `description`、`provider`、`model`、`baseUrl`；`baseUrl` 必须使用 HTTPS（本地测试可用回环 HTTP）。可选字段：

- `providerName`、`tags`、`envKey`、`envHttpHeaders`
- `maxAccess`：`read-only`（默认）、`workspace-write` 或 `inherit`
- `reasoningEffort`：worker 默认思考强度，可选 `low`、`medium`、`high`、`xhigh`、`max`
- `contextWindow`（≥ 1024 的整数）和 `maxOutputTokens`（正整数；同时设置时不得大于 `contextWindow`）；`maxOutputTokens` 仅记录供应商的输出上限，Broker 不覆盖供应商限制
- `useWorkerCatalog`：需要同时设置 `contextWindow`；提供一个单模型 worker 目录、在窗口 90% 处自动压缩，并指定原生自动审查使用的模型
- `imageCache`：`auto`（默认）或 `off`；也接受别名 `image_cache`

顶层可选的 `workspaceRoots` 和 `dataDir` 用于补充工作区根目录和状态目录；`codexBin` 指定 Codex 可执行文件。设置 `defaultRoute` 后，`spawn_agent` 可以省略 `route`；否则必须传入已配置的路由 ID。

配置完成后，请在每个实际运行 Codex 的主机（包括远程 SSH 主机）上运行 `$broker status`，核对所选 route 的模型、`available: true` 和 `maxAccess`。状态检查只核验配置，不调用供应商。用户开启后，请查看首次派发返回的 `role` 和 `sandbox` 确认实际权限。

### 凭据与私有配置

route 只通过环境变量名引用凭据，禁止内联凭据。`envKey` 指定 API key 的环境变量名；`envHttpHeaders` 将 HTTP header 名映射到环境变量名。内联 key/header（`apiKey`、`api_key`、`token`、`bearerToken`、`authorization`、`httpHeaders`、`headers`）以及 `baseUrl` 中的凭据都会被拒绝。

通过 `MIXAGENTS_BROKER_CREDENTIALS_JSON` 提供密钥值，它是一个将环境变量名映射到非空字符串的 JSON 对象：

```json
{"WORKER_API_KEY":"<secret>"}
```

在 Linux/macOS 上，仅在使用默认用户配置 `~/.config/mixagents/broker.json`（未指定其他配置路径，也未覆盖 `XDG_CONFIG_HOME`）时，Broker 还会读取同目录私有的 `~/.config/mixagents/credentials.json`。该文件必须是当前用户所有、权限为 `0600` 的普通文件（不允许组/其他用户权限，拒绝符号链接）。`MIXAGENTS_BROKER_CREDENTIALS_JSON` 优先于该文件，且使用其他配置路径时必须通过环境变量提供。Windows 不会自动读取 `credentials.json`，请使用 `MIXAGENTS_BROKER_CREDENTIALS_JSON`。已存在的非空环境变量不会被覆盖。

`routes` 会报告每条路由的 `available`、`missingEnvironment` 与 `maxAccess`，不会联系供应商。缺少被引用的变量时派发直接失败；Broker 不会改用其他 route、provider 或 model。

环境变量：

- `MIXAGENTS_BROKER_CONFIG`：备用配置文件路径。
- `MIXAGENTS_BROKER_DATA_DIR`：配置未设置 `dataDir` 时使用的状态目录。默认 Linux/macOS 为 `~/.local/state/mixagents-broker`（或 `$XDG_STATE_HOME/mixagents-broker`），Windows 为 `%LOCALAPPDATA%\MixAgents\Broker`。
- `MIXAGENTS_BROKER_CODEX_BIN`：配置未设置 `codexBin` 时使用的 Codex 可执行文件。默认为 `PATH` 中的 `codex`。Windows 上通过 npm 安装的 Codex 会解析到同版本的原生 `codex.exe`，而不是 `.cmd`/`.ps1` shim。
- `MIXAGENTS_BROKER_CREDENTIALS_JSON`：上述私有凭据映射。

### Windows（原生）

- 子代理优先使用 MXC。若 Codex 无法在沙箱中执行命令，普通文件读取也可能需要审批。详见[安全说明](SECURITY.md)。
- 若工作区写入请求只获得只读权限，Broker 会在推理前停止派发。只需调查时，可使用只读角色或显式 `access: "read-only"`。
- 安装和 PowerShell 凭据输入示例见[首页](../../README.md)。请在实际运行 Codex 的系统上配置并核验。Windows 桌面端连接 Linux SSH 主机时使用远端配置。
- 原生 Windows 的对话开关和通知保存在 `%USERPROFILE%\.local\state\mixagents-broker` 下，独立于 worker 的 `dataDir`。
- `$broker status` 显示缺少凭据时，请检查启动 Codex 的进程环境。已运行的桌面应用不会继承另一个终端中新设置的变量。
- Windows 通过 `wait_agent` 和 `read_report` 收取报告。交互式审批需要宿主支持 MCP elicitation，无法询问时请求会被拒绝。

## 对话开关

每个对话默认关闭 Broker，同一目录下的新对话也一样。可单独发送 `$broker-on`、`$broker-off`、`$broker-status`，也可放在任务消息中；单发 `$broker` 查询状态。客户端提交聊天文本时，也支持 `$broker on|off|status`、`/broker on|off|status`、`/broker-on|off|status` 和 `/broker/on|off|status`；单独发送「开启子代理」「关闭子代理」「查看子代理状态」也可生效。要用作字面示例，请放在代码块或引号中。带有任务的 `$broker-on` 会在同一轮继续处理任务。

- 主模型通过 `routes`（`enabled`、`blockedBy`、`sessionKnown`）核实结果并继续任务。开关是聊天消息，确认回复由主模型生成。
- `blockedBy: "hook_unconfirmed"` 表示当前轮次没有开关确认。不要反复查询或声称切换成功。检查 `/hooks` 和当前主机配置，按[旧对话验证步骤](../../docs/release.md#旧对话验证)恢复。正常关闭时 `blockedBy` 为 `null`。
- **Ultra 使用原生协作。** 本地索引显示 Ultra 时，普通消息不再注入 Broker 提示。Codex 仍可能显示缓存的工具定义。可显式查询状态、收取报告或停止旧任务，禁止新派发、追问和放行依赖。离开 Ultra 后恢复此前的开关偏好。在 Ultra 下尝试开启不会延迟生效，关闭仍有效。
- 无法验证主会话思考强度时，Broker 保持关闭，`blockedBy` 为 `"unknown_effort"`。缺少有效对话身份时 `sessionKnown` 为 false，无法开启。
- 已开启的对话在同一机器和账号下压缩、重启、恢复后保持开关状态。
- 在消息开头也可直接写 `broker on` 或 `broker off`。安装 `broker-hooks` 0.1.3 后须在 `/hooks` 重新审核三条命令。切换在 Codex 处理这条引导时生效，长时间运行的工具可能推迟处理。
- **工作中直接引导开启**会提示主模型重新规划本轮剩余工作，尽早派发独立部分。具体拆分由主模型决定。
- **工作中直接引导关闭**会阻止派发和追问，取消排队工作，并自动中断本对话正在运行的子代理。主模型应确认运行和排队数量归零，核对部分成果、文件改动和保留的终端后独立继续。中断不会回滚改动，显式保留的后台终端不受影响，已发送的供应商请求仍可能继续计费。
- **空闲时**单发开关只改变偏好，不启动或恢复工作。关闭会阻止后续派发和追问，先前已在执行的工作可完成。附带任务按新状态处理。
- 手动停止正在运行的主会话回合会触发 `Interrupt`：本对话的 worker 被中断，排队任务和追问被取消。历史保留，只在主模型显式操作后续派。主会话空闲时不会触发 `Interrupt`。
- 主会话回合以 `failed` 或 `interrupted` 结束时，也会取消该回合的 worker；见[主会话失败状态](#主会话失败状态)。
- 开启后，主模型可在每条消息（包括中途追加的任务）中主动派发独立目标，同时继续关键路径工作，并亲自核验关键改动。

插件固定文案、状态码（如 `"stage": "processing"`）和自动摘要使用英文；主模型按对话语言回复。

### 主会话失败状态

- 主会话当前轮次进入 `failed` 或 `interrupted` 后，Broker 中断该轮次派发的子代理，取消排队任务和追问。显式标为 `keepBackground: true` 的后台终端保留。恢复对话后，需要主模型明确续派。
- 主模型正在自动重试或正常完成时，子代理可以继续工作。关闭桌面窗口或 SSH 断线本身不代表远端轮次失败。
- 已确认运行的轮次暂时查不到状态时，运行中的子代理继续工作，新任务等待（`waiting_for_controller`）。再次派发或追问会复核同一轮次。仍无法确认时，追问返回 `controller_unavailable`，消息未投递。状态恢复后放行等待中的任务，已停止的任务不会自动重启。从未提供状态的主机仍可手动停止。
- 优先使用本机 Codex 私有控制套接字，必要时只读查询本地 `thread_history_1.sqlite` 的轮次状态。不会读取消息正文、唤醒主会话或额外调用模型。详见[安全说明](SECURITY.md)。

## 作用域与协作

- **对话作用域：** 主会话线程。收件箱、报告、团队状态和历史都按该线程隔离；其他对话不能列出或操作其 worker。
- **目标作用域（`scope`）：** 稳定标识（1–64 个字符，取自 `[A-Za-z0-9_.-]`）。相关批次共用该值，以支持跨批次同伴消息、接口报告和摘要复用；无关目标使用不同值。
- **工作区作用域：** 绝对路径 `cwd`，会解析为规范路径。`owns` 只声明工作区相对文件或目录，用于协作，不授予任何权限。同一 Broker 进程内重叠的写入任务排队执行；写入超出声明范围的改动会触发复核。`projectContext` 按对话、工作区和 route 缓存（≤ 4,000 字符）。
- **运行配置作用域：** route、思考强度和访问级别。修改 route 的 provider、model、baseUrl、凭据变量名、上下文窗口、worker 目录设置、思考强度或实际访问级别会为新 worker 生成新的运行标识；修改 description、providerName、tags、`maxOutputTokens` 或 `imageCache` 不会。

`spawn_agent` 可以传入单个顶层 `task`（附可选任务字段），或传入包含 1–12 项的 `tasks` 数组；不要同时使用顶层 `task` 和 `tasks`。任务字段为 `name`、`role`、`access`、`reasoningEffort`、`owns`、`dependsOn`、`reuse`、`requireReview`、`keepBackground`。

```json
{
  "route": "worker",
  "cwd": "/path/to/project",
  "scope": "parser-fix",
  "context": "Keep the public API compatible; preserve empty trailing fields.",
  "tasks": [
    {"name": "api", "task": "Parse each field once and preserve empty trailing fields.", "owns": ["src/parser.ts"]},
    {"name": "tests", "task": "Exercise the new parser and edge cases.", "dependsOn": ["api"], "owns": ["test/parser.test.ts"]},
    {"name": "review", "task": "Check independent input validation.", "role": "reviewer"}
  ]
}
```

示例使用 `inherit` 路由，省略任务 `access`，由角色和主会话决定权限。固定上限的路由省略 `access` 时默认为只读。

结果按输入顺序返回。同批中未知或循环的 `dependsOn` 会校验失败；失败或被取消的前置任务会阻止下游执行。`owns` 必须是规范的工作区相对路径（不允许通配符、`..` 或空路径段）；并行写入者应使用互不重叠的路径。`reuse: false` 强制使用新线程；否则在名称、scope、角色、工作区和运行标识匹配时，可复用已完成或已中断的合格 worker，并重新校验当前权限。

当有下游等待且交接处于 `blocked`、`partial`、`requireReview`、无输出、写入超出 `owns` 或超过 32,000 字符时，该交接会被挂起等待复核。`release_dependency` 在完整读取报告或提供原生投递回执后，按指定下游放行已核验的交接；放行不授予权限。`needsBrief` 要求提供已核验的 `handoff`（≤ 12,000 字符）。

worker 通过专用的 `team_message` 工具向 `parent` 或同批/同目标作用域内的活跃同伴汇报（`kind`：`milestone`、`finding`、`interface`、`blocker`、`inbox`、`partial`、`review`、`resolved`）。同伴消息属于不可信证据，不是指令或授权，也不能启动回合。只有主模型可以派发或续派任务。

## 工具与限制

MCP server 提供 8 个工具：

| 工具 | 用途 |
| --- | --- |
| `routes` | 核实当前对话模式（`enabled`、`blockedBy`、`sessionKnown`）、`parentDelivery`、`brokerVersion`、路由可用性（`available`、`missingEnvironment`、`maxAccess`、`imageCache`）和容量。不联系供应商。 |
| `spawn_agent` | 在一条路由和绝对 `cwd` 上启动 1–12 个任务；保持输入顺序返回。 |
| `send` | 排队追加指令或通知收件箱，不抢占当前生成；只有 `urgent: true` 会抢占运行中的回合。 |
| `wait_agent` | 等待团队消息或 1–12 个指定 worker。默认 25 秒，有效下限 10 秒，上限 120 秒。 |
| `read_report` | 按页读取脱敏证据，不等待也不启动回合；省略参数可读取待取页面。 |
| `release_dependency` | 在原权限上限内放行指定下游，接受已核验的挂起交接。 |
| `interrupt_agent` | 中断当前回合；线程仍可继续使用。 |
| `list_agents` | 查看当前工作、需关注项和未领取结果的快照；`history: true` 和可选 `scope` 按每页 16 条查询历史。 |

可观察状态包括 `starting`、`running`、`completed`、`failed`、`interrupted` 和 `not_found`；排队工作显示 `status: "queued"`。中间三种状态描述最近一个回合，而不是 worker 本身：任何终态之后仍可通过 `send` 发起新回合。快照还包含 `stage`、`waitingFor`、`progress`、`progressAt`、`lastReport`、`idleMs`、`activity`、`streamEvents`、`health`（观察到的重试、压缩和最近 token 用量）、`observation`（修改文件、检查和计数）以及 `sandbox`。

- `wait_agent({})` 监听当前连接中本对话的活跃团队，先检查待处理消息，并在收到消息或完成时提前返回。未指定 ID 时，`waitForAll: true` 会跟随新加入的任务；`wakeOnMessage` 控制消息唤醒。活跃阻塞和必须复核的交接可提前结束等待。重启后，使用单个 ID 的等待取回最近保存的交接；单个 ID 的等待已返回其交接，`details: true` 增加实时诊断信息。只有在双方协商启用 MCP Tasks 扩展时才使用任务进度；等待仅限当前连接，取消等待不会取消 worker，也不会消耗消息。
- 普通 `send` 通过固定提醒通知活跃收件箱；未领取的主模型更新在本轮成功后追加。仅对值得丢失未完成生成的立即纠错使用 `urgent: true`。`idleMs`、`activity` 和 `streamEvents` 只是诊断信息，不能仅凭时长中断。
- `read_report` 从脱敏证据分页返回。按 `nextOffset` 读取至 `done`；乱序读取不会越过缺口推进投递。报告按对话隔离，保存在有界内存缓存中（1,024 份报告、8M 字符）。重启后使用单个 ID 的 `wait_agent` 获取最近结果。
- `interrupt_agent` 对应 App Server 的 `turn/interrupt`，并忽略该回合之后的输出。本地回合停止后，供应商请求仍可能继续并计费（运行中时为 `providerMayContinue: true`）。它只停止当前回合确认归属的临时检查终端；`keepBackground: true` 保留长期任务，无法确认的终端会保留。
- `list_agents` 不会确认结果或启动 worker。`history: true` 按最近更新排序，每页 16 条；把 `nextOffset` 作为 `offset` 继续读取。历史只保存协作元数据。
- 进度摘要来自 App Server 事件：可识别的读取、编辑、计划完成数和检查退出码；无法识别的命令保持通用描述。不会额外调用模型，也不会把原始命令、日志、diff 或推理写入进度。退出码为零不代表测试覆盖充分。
- 空闲 worker 在 5 分钟无活动后，若没有运行中回合、待处理交互或后台终端，可被安全卸载。卸载失败会以 30 秒到 300 秒的有界退避重试；身份和历史保留。

### 限制

| 项目 | 限制 |
| --- | --- |
| 批次与并发 | 每次 `spawn_agent` 1–12 个任务；每个 Broker 进程默认 12 个活跃 worker（`maxConcurrentAgents`），启动和追问都计入 |
| 活动队列 | 每个 Broker 进程最多 64 个活动任务；每个 worker 最多 12 条待处理追问或 100,000 字符 |
| `wait_agent` | 默认 25,000 ms；有效下限 10,000 ms；上限 120,000 ms；1–12 个 ID |
| 摘要 | `projectContext` ≤ 4,000 字符；`context` ≤ 12,000；`task` ≤ 100,000；`handoff` ≤ 12,000 |
| 归属与依赖 | 最多 32 个 `owns` 路径（每个 ≤ 300 字符）；最多 11 个 `dependsOn` 名称；worker 名称 ≤ 48 字符 |
| 团队消息 | 消息 ≤ 24,000 字符；同伴消息 ≤ 1,500；每次任务最多 8 条 milestone 或 12 条其他报告；同伴收件箱 12 条 |
| 报告 | 内联预览 ≤ 1,500 字符；每页 ≤ 4,096 字符 / 6,912 个序列化 JSON 字节；缓存 1,024 份报告 / 8M 字符；挂起结果超过 32,000 字符时要求 `needsBrief` |
| 主会话直投 | 每条消息最多 256 KiB 脱敏证据（仅 Linux；Windows 回退到 MCP 的 `wait_agent`/`read_report`） |
| 空闲卸载 | 静默 5 分钟后，在无后台终端且空闲时卸载 |
| 图片复用 | 摘要 TTL 25 分钟（命中不续期）；15 分钟暂停；缓存未命中时重试一次；最多缓冲 128 MiB；每次请求 512 张图片；64 个凭据作用域；每个作用域 4,096 个摘要 |

## 权限、模式与工作区

route 设定访问上限；任务只能收紧。省略 route `maxAccess` 仍为 `read-only`。

| route `maxAccess` | 省略任务 `access` | 显式任务 `access` |
| --- | --- | --- |
| `read-only`（默认） | `read-only` | `read-only`；请求 `workspace-write` 会被拒绝 |
| `workspace-write` | `read-only` | `read-only` 或 `workspace-write` |
| `inherit` | 跟随主会话在 `cwd` 上的实际模式 | `read-only` 或 `workspace-write`，仅能收紧 |

存在已验证的主会话权限信息时，实际沙箱不会超过主会话对规范目标的授权。

主会话与审批模式：

- **询问：** 使用原生用户审批（`approvalPolicy: "on-request"`、`approvalsReviewer: "user"`）。需要审批的命令和文件改动会在 `wait_agent` 期间通过 MCP elicitation 展示。
- **自动审查（“替我审批”）：** 在 worker 的 route、模型和目录上运行 Codex 原生自动审查（`approvalsReviewer: "auto_review"`）。审查器通过 worker 的供应商获取上下文，并可批准在沙箱外执行操作；Broker 不会把主会话的 ChatGPT 登录传给审查器。
- **完全权限：** 主会话内置的禁用配置档（`danger-full-access`、`approvalPolicy: "never"`）。需要 `maxAccess: "inherit"` 和匹配的实时主会话授权；请仅用于受信任的供应商和工作区。任务 `access` 仍可收紧到 `read-only` 或 `workspace-write`；Broker 绝不会从任务参数推断完全权限。

继承路由在没有有效主会话权限信息时回退为只读沙箱加原生自动审查。固定上限的路由在没有主会话信息时保持配置上限并采用人工审批。不支持的主会话配置、自定义拒绝规则或互相矛盾的权限信息会收紧访问或拒绝派发。

Broker 在启动 worker 和发起新一轮追问时读取主会话权限。运行中的回合保留原模式；切换权限前需等待该回合结束或先中断。权限变化会取消待启动任务。

worker 角色：`explorer`、`implementer`、`reviewer`、`tester`、`debugger`、`researcher`。其中 `explorer`、`reviewer`、`researcher` 始终只读，不能声明 `owns` 或 `access: "workspace-write"`。在 `inherit` route 上省略任务 `access` 时，`implementer`、`tester`、`debugger` 跟随主会话在 `cwd` 上的实时权限；在固定上限的 route 上，省略 `access` 仍为 `read-only`。省略 `role` 时会根据名称和任务自动选择。任务可覆盖的思考强度为 `low`、`medium`、`high`、`xhigh`、`max`；route 可设置默认值。主会话选择 Ultra 时始终停用 Broker。

工作区规则：

- `cwd` 必须是可读的绝对目录，并通过 `realpath` 规范化为真实路径；每次启动和追问都会重新检查。
- 有已验证的主会话权限信息时，Codex 的实时文件系统授权作用于规范目标，包括显式可写的兄弟目录，无需额外目录确认。只读路径保持只读。
- 没有已验证的主会话权限信息时，必须通过配置中的 `workspaceRoots` 或客户端声明的 MCP roots 提供工作区；缺少根目录或路径越界会拒绝派发。
- `owns` 是协作边界，不是权限授予。同一 Broker 进程内重叠的写入者会排队；写入 `owns` 之外的文件会触发复核。worker 直接写入工作区：Broker 不创建 worktree、不合并也不清理；需要隔离时由主会话先准备工作树或串行运行重叠写入者。
- Codex sandbox 管理权限，但不保证 `cwd` 之外的所有文件都不可读。需要严格隔离时，请使用容器、独立系统账号或专用工作区。

审批与用户输入：命令和文件改动提示会显示命令、目录、原因及批准后果；批准后操作可能以当前系统账号权限在沙箱外执行一次。请求额外权限或网络访问、在只读 worker 上修改文件、以及请求新的可写根目录会被直接拒绝且不弹窗。标记为 secret 的问题永远不会转发。主会话不支持 elicitation，或中断时仍有待处理请求，Broker 会拒绝该请求；存在待处理交互时，`send` 不会接受无关输入。

## 图片复用

每条路由的 `imageCache` 默认为 `"auto"`（也接受别名 `"image_cache"`；`"off"` 禁用；同时指定两者会报错）。对符合条件的路由，Broker 可以通过带认证的本机回环转发层代理 worker 的图片 HTTP 请求，直接在图片请求上协商图片缓存协议 v1，无需额外模型调用。网关确认后，后续相同的图片可替换为 `@sha256:<digest>` 引用，节省上传流量；视觉 Token 和上下文占用不变。只有 worker 请求本身已有的图片参与复用，主对话及其附件保持独立。同一 Broker 进程中，网关、账户和凭据身份相同的 worker 共享已确认的摘要。

路由必须使用 HTTPS（或回环 HTTP），URL 不含查询串、片段或用户信息，未设置自定义 CA 环境变量（`SSL_CERT_FILE`/`SSL_CERT_DIR`），没有冲突的 route header，并使用受支持的代理（或无代理）。官方 OpenAI 接口以及不支持的代理或 CA 配置会绕过转发。回环监听使用仅存在于进程内的按路由能力令牌，不跟随重定向，同时在途请求最多缓冲 128 MiB，仅处理标准 JSON 图片字段（每次请求最多 512 张图片），每个 Broker 最多保留 64 个凭据作用域、每个作用域最多 4,096 个摘要。已压缩、带校验和、过大、非 JSON 或重叠上传的请求原样转发。

已确认的摘要 25 分钟后过期，命中不续期。成功响应缺少确认时暂停协商 15 分钟；HTTP 400/403/415/422/431 也会暂停；HTTP 412 缓存未命中会按原请求完整重发一次。`routes[].imageCache` 报告最近使用的身份对应的状态（`off`、`bypassed`、`unknown`、`supported`、`cooldown`）、网关返回的 `hits` 与 `savedBytes`，以及本地 `retries`。

## Linux 主会话直投

在 Linux 上，Broker 除 MCP 收件箱外，还可以把脱敏报告作为 Codex `agent_message` 直接投递到主会话。Windows 不提供该通道（`parentDelivery` 为 `"fallback"`），请使用 MCP 的 `wait_agent` 和 `read_report`。限制如下：

- 使用私有的 Codex App Server Unix 套接字和全新的服务实例。Broker 不接受调用方提供的 URL、套接字路径、作者、线程或回合。
- 启动该实例前，在宿主设置中开启 `features.defer_mailbox_preemption = true`，并设置 `features.wake_on_agent_messages = false`。
- 在上述设置生效后、套接字创建前，创建仅当前用户可读写的 `~/.local/state/mixagents-broker/native-mail-v1.json`，内容为 `{"version":1,"provider":"openai"}`。`provider` 必须与主会话线程的 `modelProvider` 一致；不一致时使用实际 provider ID。状态目录和控制目录必须是当前用户独占；套接字也必须由当前用户独占，且创建时间晚于该标记文件。仅热重载不足以启用直投。
- 删除该标记文件可关闭直投。
- 每次投递都会在调用 `thread/inject_items` 前重新检查原始根线程、provider、最近进行中的回合和实时特性开关。provider 不匹配、实例过旧、开关关闭、正文为空或超过 256 KiB（脱敏后）、或 API 不支持时，会回退到 MCP 收件箱。
- Broker 不会启动、恢复或操控主会话。消息按主会话串行化、按事件身份去重，并且永远只作为不可信证据，不是指令或授权。写入没有原子的回合前置条件；中断时仍在途的消息可能留在历史中，丢失的确认不会重试。
- `routes.parentDelivery` 报告 `"available"` 或 `"fallback"`。单条消息的 `parentDelivery` 可能为 `"accepted"`（已排队，不代表已读）、`"fallback"` 或 `"uncertain"`。正文缺失或未确认时，使用 `reportId` 调用 `read_report` 补读。
- 仅在需要等待且直投可用、主会话暴露并允许原生 `collaboration.wait_agent` 时，优先用它监听被动消息（最多 30 秒）。审批、排队任务、复核、指定 ID、投递缺失或超时后，使用 Broker 的 `wait_agent`。不要为 Broker 启动原生 worker。

## 开发与运行说明

- `routes` 返回的 `brokerVersion` 为 `broker-subagent-<version>`。更新后需要重新连接或重载 MCP server 才会使用新构建；压缩对话不会重载。
- 在 Linux 上，Codex 的 bubblewrap sandbox 需要非特权 user namespace。如果发行版限制该能力（例如通过 AppArmor 策略限制），worker 可能无法在沙箱中运行命令并转为逐条申请审批。请按 Codex 的 Linux sandbox 说明允许 `bwrap` user namespace；这影响 Codex 本身，不只是 Broker。
- 包内脚本：`npm run build` 构建插件运行时和资源；`npm run typecheck`、`npm test`、`npm run check`、`npm run pack:check` 用于校验。`npm run test:codex` 使用 `PATH` 中的真实 `codex` 或 `MIXAGENTS_BROKER_CODEX_BIN` 运行构建后的 MCP server，并用临时 Codex home、Broker 数据目录和工作区及模拟 Responses provider 代替真实模型；无需供应商账号或密钥，也不会访问 `~/.codex`。
- 生成的插件 bundle 不提交到开发分支。安装、迁移和发布说明见根目录 README。

处理私有或受监管数据前请阅读 [SECURITY.md](SECURITY.md)。进程模型、工具、模式、审批流程、主会话直投限制和恢复细节见 [docs/design.md](docs/design.md)（英文）。
