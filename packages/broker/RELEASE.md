## 分角色权限与安装核验

- 0.2.25 统一了快速开始、配置样例和代装指引。新建可信路由时显式配置 `"maxAccess": "inherit"`。探索、审查、调研保持只读。实现、测试、调试默认跟随主会话在目标目录的权限，包括完全权限。
- 升级不会修改已有路由。省略 `maxAccess` 仍为只读。安装后通过 `$broker status` 核对目标路由，首次派发时确认实际沙箱。

`broker-hooks` 沿用 0.1.1。从 0.2.22 或更早版本升级时，请在 `/hooks` 重新审核三个钩子。

## Codex

Broker 0.2.25 aligns setup instructions and examples for trusted providers. Set `"maxAccess": "inherit"` to let implementers, testers and debuggers follow live controller permissions, including Full Access. Explorers, reviewers and researchers stay read-only. Existing routes are preserved. A missing limit still defaults to read-only. Verify the route with `$broker status` and check the sandbox on the first dispatch.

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
