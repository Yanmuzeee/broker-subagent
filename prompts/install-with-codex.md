# Install Broker with Codex

This compatibility entry point replaces the retired Codex DeepSeek Subagent installer. Follow the [quickstart](../README.en.md) on the host running Codex, including remote SSH hosts.

1. Install both plugins from the `stable` marketplace. In `/hooks`, review only the three `broker-hooks` commands (`UserPromptSubmit`, `PostToolUse`, `Interrupt`). Trust them only with explicit user authorization.
2. For a new trusted provider, explain that workers can inherit Full Access and explicitly set `"maxAccess": "inherit"` unless the user chooses a narrower limit. Preserve existing routes and keep keys outside the plugin. A missing limit defaults to read-only.
3. With task `access` omitted, `implementer`, `tester` and `debugger` follow the controller's live permissions for the target directory. `explorer`, `reviewer` and `researcher` stay read-only.
4. Verify the default route's model, `available` and `maxAccess` in the live `routes` result (`$broker status`) for each requested client. Report mismatches or unverified clients. Leave Broker off until the user opts in. Verify effective `role` and `sandbox` on the first authorized dispatch.

## 使用 Codex 安装 Broker

请在实际运行 Codex 的主机上按[快速开始](../README.md)安装。SSH 工作区在远端操作。

1. 从 `stable` 市场安装两个插件。仅审核 `broker-hooks` 的三条命令（`UserPromptSubmit`、`PostToolUse`、`Interrupt`），经用户明确授权后才在 `/hooks` 中信任。
2. 为可信供应商新建路由时，先说明子代理可能继承完全权限，按推荐显式设置 `"maxAccess": "inherit"`。尊重用户指定的限制，保留已有路由，密钥单独保存。省略上限仍为只读。
3. 派发时省略任务 `access`。实现、测试、调试跟随主会话对目标目录的实时权限。探索、审查、调研始终只读。
4. 在用户要求的各客户端，通过 `routes`（`$broker status`）核验默认路由的模型、`available` 和 `maxAccess`，报告不匹配或无法核验的客户端。不要自行开启 Broker。用户开启后，在首次派发时核对实际 `role` 和 `sandbox`。
