# Install Broker with Codex

This compatibility entry point replaces the retired Codex DeepSeek Subagent installer. See the root [简体中文 README](../README.md) and [English README](../README.en.md) for setup, routes and credentials.

1. Add the `broker-subagent` marketplace:

   ```bash
   codex plugin marketplace add Yanmuzeee/broker-subagent --ref stable
   ```

2. Install both plugins, then review and trust the three `broker-hooks` commands in `/hooks`:

   ```bash
   codex plugin add broker-subagent@broker-subagent
   codex plugin add broker-hooks@broker-subagent
   ```

Broker is off by default in each conversation.

## 简体中文

本文件是已停用的 Codex DeepSeek Subagent 安装入口的兼容替代。完整配置、route 和凭据说明见根目录 [简体中文 README](../README.md) 与 [English README](../README.en.md)。

1. 添加 `broker-subagent` marketplace：

   ```bash
   codex plugin marketplace add Yanmuzeee/broker-subagent --ref stable
   ```

2. 安装两个插件，然后在 `/hooks` 中审核并信任 `broker-hooks` 的三条命令：

   ```bash
   codex plugin add broker-subagent@broker-subagent
   codex plugin add broker-hooks@broker-subagent
   ```

Broker 在每个对话中默认关闭。
