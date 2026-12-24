# agent-comm-delivery delta

## Purpose

平台通知/告警的默认投递契约：内部原生通道（inbox/websocket/sse）为默认，通用通道（email/webhook）可选，Mattermost 不再作为内置通道、默认路由或专用模块存在于 active 代码中。

## ADDED Requirements

### Requirement: 内置通知通道不含 Mattermost

`lib/notification-channels/index.js` 的 `builtinChannels` MUST 只包含 `websocket`、`sse`、`inbox`、`email`、`webhook` 五个通道；MUST NOT 注册 `mattermost` 通道或 import `lib/mattermost-notify.js`。未配置的通道 MUST 继续返回结构化 skipped，而不是伪造成功。

#### Scenario: 内置通道表只列原生/通用通道

- **WHEN** 读取 `builtinChannels.map((c) => c.id)`
- **THEN** 返回 `["websocket","sse","inbox","email","webhook"]`（顺序可固定），不含 `mattermost`
- **AND** 向 `deliver({id:"m",event:"task.completed",payload:{}}, ["mattermost"])` 不会声称 Mattermost 投递成功

### Requirement: 通知路由不输出 Mattermost

`lib/notification-router.js` 的 `NOTIFICATION_PROFILES` 与 `PRESET_NOTIFICATION` MUST NOT 包含 `mattermost`；`curator` MUST 为 `["inbox","email"]`，`operator` MUST 为 `["inbox","webhook"]`，`knowledge-curation` preset MUST 为 `["inbox","email"]`，`standard`/默认 MUST 保持 `["inbox","websocket"]`。

#### Scenario: 运营/知识整理预设走内部与通用出口

- **WHEN** 调用 `resolveChannels({roleProfile:"operator"})`、`resolveChannels({roleProfile:"curator"})` 与 `resolveChannels({presetId:"knowledge-curation"})`
- **THEN** 三次结果的 `channels` 都含 `inbox` 且都不含 `mattermost`；operator 含 `webhook`，curator 与 knowledge-curation 含 `email`
- **AND** `resolveChannels({})` 返回 `["inbox","websocket"]`

### Requirement: 监控告警默认投递到原生通道

`lib/monitoring-adapter.js` 的告警规则 channels MUST NOT 包含 `mattermost`，且至少包含 `inbox`；`agent_stalled` MUST 投 `["inbox","email"]`，`agent_error_spike` MUST 投 `["inbox","email","webhook"]`，`memory_quota_exceeded` MUST 投 `["inbox"]`。

#### Scenario: 心跳/错误率/配额告警不依赖 Mattermost

- **WHEN** 用构造的事件触发 `createMonitoringAdapter({deliver})` 的 `agent_stalled`、`agent_error_spike`、`memory_quota_exceeded`
- **THEN** `deliver` 被调用时传入的 channels 均含 `inbox` 且不含 `mattermost`
- **AND** 在没有 `MATTERMOST_WEBHOOK_URL` 的环境下不抛错

### Requirement: Mattermost 专用模块退出 active 代码

`lib/mattermost-notify.js` 与 `lib/mattermost-notify.test.js` MUST 被删除；`lib/notification-channels/index.js`、`lib/notification-router.js`、`lib/monitoring-adapter.js` 中 MUST NOT 出现 `mattermost` 的通道注册、路由或 import；通用 `email`/`webhook` 通道 MUST 保持注册。

#### Scenario: 删除后不留专用入口

- **WHEN** 检查 active 通知源码与 `lib/` 下文件
- **THEN** `lib/mattermost-notify.js` 不存在，上述三个 active 文件 textual 不含 `mattermost`（大小写不敏感）
- **AND** `builtinChannels` 仍包含 `email` 与 `webhook`