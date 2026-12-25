---
stories:
  - us-acp-harness-adaptation
  - us-acp-live-model-switch
  - us-acp-harness-model-display
  - us-acp-context-control
  - us-acp-context-inspector
lane: deep
---

# Proposal: facet-harness-context-control — Harness 适配、真实配置展示、会话内模型切换与上下文控制

## Stories

- `us-acp-harness-adaptation`
- `us-acp-live-model-switch`
- `us-acp-harness-model-display`
- `us-acp-context-control`
- `us-acp-context-inspector`

## Why（2026-12-25 用户要求）

用户指出 Facet `#/chat` 的「harness 的适配、展示和模型选择、上下文控制」必须加强。现状实测：

- `opencode` 在 catalog 里声明 `adapter: "acp"`，但 `acpArgs` 缺失；`localAcpSpawnSpec` 直接拉起 `opencode` TUI，
  `initialize` 永不返回——显示「已安装」却连不上。
- `claude-code` / `codex` 的 `session/new` 已经返回真实 `configOptions`（模型、思考力度等），`opencode acp` 同样返回真实模型列表；
  但 facet 握手只存 `capabilities`，丢掉 `agentInfo` / `configOptions` / `modes`；`/harnesses` 仍用静态 `MODEL_HINTS`（claude-sonnet-4-5 等，和真实选项完全对不上）。
- 前端切模型/思考直接 `clearToDraft()` 新开会话，没走 ACP `session/set_config_option`，与 catalog 声明的 `liveModelSwitch` 不符。
- 上下文只显示 `used / size cost` 单个 pill；没有占比、阈值告警、详情面板，不能开关已发布规则自动注入，
  也没有回合级模型归属与注入上下文记录。

## What Changes

1. **Harness 适配**
   - `lib/harness-catalog.json` 给 `opencode` 补 `acpArgs: ["acp"]`；新增 catalog 测试钉住已安装 ACP harness 的入口参数。
   - `facet/acp-chat.js` 握手保存 `agentInfo`、规范化 `configOptions`（兼容旧版 `models` 结构）、`modes` 到会话记录并持久化；
     成功后把该 harness 的真实配置摘要写入 `<storeDir>/harness-meta.json` 缓存。
   - `GET /api/acp-chat/harnesses` 返回缓存的 `modelOptions` / `configOptions` / `agentInfo`，`models` 兼容字段也优先取真实缓存。
   - `localAcpSpawnSpec` 与 `AcpChatSession` 传递 `effort`（doubao 继续走 `--effort`，其它 harness 走 config option）。
2. **模型/思考选择**
   - 新增 `AcpChatSession.setConfigValue(configId, value)`：调用 ACP `session/set_config_option`，更新并持久化 `configOptions`/`model`/`effort`。
   - 新增 `POST /api/acp-chat/sessions/:id/config`（`{configId, value}`），成功返回会话配置；不支持时返回具名错误 `CONFIG_OPTION_UNSUPPORTED` / `CONFIG_VALUE_INVALID`。
   - `session/new` 后若草稿/记录里的 `model`/`effort` 与 Agent 当前值不同且在 options 内，自动 `session/set_config_option` 应用；旧版 `models` 归一为 model 配置项。
   - 前端：活动会话切模型/思考直接 live 调用，不再 `clearToDraft`；草稿态的选择按 harness 存 localStorage，并在 `POST /sessions` 与首轮握手时应用；失败保留会话并显示可读提示。
   - 每轮 `runTurn` 记录当时的 `model`/`effort` 到 turn，前端在回合元信息与会话列表展示。
3. **Harness/模型展示**
   - 头部状态徽标展示 `<Harness> v<version> · 已连接`；模型下拉使用真实 `configOptions` 的 value/name/description；有 `thought_level` 配置时出现「思考力度」下拉。
   - 欢迎卡片显示缓存版本与可用模型数；会话列表项显示 Harness + 模型值；回合底部显示该轮模型与 usage。
4. **上下文控制**
   - 头部上下文 pill 显示 `used / size · 百分比%` 与进度条（≥75% 警告、≥90% 危险），只有 cost 时显示成本，未上报时明确显示「上下文未上报」。
   - 新增上下文详情面板：用量/百分比/成本/更新时间、注入摘要、按会话的「自动注入已发布规则」开关（`POST /api/acp-chat/sessions/:id/context`，默认开启并持久化）、
     「压缩上下文」（仅当 Agent `availableCommands` 声明 compact 时可用，发送 `/compact` 命令回合）、「新开上下文」（保留 Harness/模型/思考/目录清空到草稿）。
   - `runTurn` 在记录里写入 `contextMeta`（已发布规则注入条数、@ 文件引用、附件数），回合 UI 展示「上下文：规则 n · 引用 n · 附件 n」。
   - 关闭规则注入后，同 cwd 后续回合跳过已发布规则文本块；重新开启恢复。

5. **Context 检查器与智能体可读出口**
   - 每轮 `runTurn` 在发出 ACP `session/prompt` 前构造并持久化 `turn.contextManifest`：
     `version/captured/capturedAt/promptHash/blocks/sections/rules/mentions/attachments/totals`；
     `sections` 拆分「已发布规则注入 / 用户消息 / 附件与 @ 提及 content blocks」，媒体 base64 仅记字节数不重复落盘。
   - 握手时持久化 `handshake: {protocolVersion, authMethods}`；Context 快照统一投影 `agentInfo/capabilities/modes/configOptions/availableCommands`。
   - 新增 `GET /api/acp-chat/sessions/:id/context`（JSON）与 `?format=markdown`（或 `Accept: text/markdown`）：
     返回 `session/contextWindow/harness/injection/latestPrompt/turns/links`；明确标注 Harness 内置 system prompt/tools/skills 的 token 细分不可见，不伪造。
   - 旧回合无 `contextManifest` 时返回 `captured:false` 降级结构并提示「未保存当时实际发送的完整 Prompt」，不伪造历史规则原文或 hash。
   - `#/chat` 新增 Context 检查器（头部 Context 按钮 / 上下文设置入口，右侧 dock 切换「会话设置 / Context 检查器」）：
     展示智能体可读 JSON/Markdown 绝对地址与复制操作、选中回合真实 Prompt 各 section、逐轮 Timeline、Harness 握手申报、token 用量与规则注入状态；刷新不触发 Harness 调用。

## 本轮不做

- 不改 ACP 协议、不做跨 Harness 模型名映射或自动降级
- 不做自研上下文摘要/压缩，只调用 Harness 自己声明的 compact 命令
- 不做计费/预算控制
- 不发布上线（按用户要求本地多轮迭代满意后再上线）