# Proposal

## Why

通道已各自跑起来，但没有共同的会话/归属/身份/历史模型：只有 Chatwoot 有“谁在接待”与转人工；`handoff_to_human` 因不可注入的 per-bot env 实际不可用；`channel_identity` 无生产者；人工期间消息不回灌 AI。你已定 **B：Chatwoot 作为唯一人类接手台**。

## What Changes

- 新增 `ConversationThread`：`(surface, threadKey)`、participants、ownership、window、historyRef；窗口与 IM 通道共用。
- **所有权成为通用事实**：每个通道可回答 human/ai/unassigned/unsupported；停止与交还走同一状态机；变更留事件。
- **Chatwoot = 唯一人台**：非 Chatwoot 通道交人时确保 contact/conversation、指派真人、写来源摘要；真人回复回传原通道。
- identity crosswalk 入站即写；用量按同一键。
- 人类接手期间的往来回灌 AI；交还后不得重述人话。
- `handoff_to_human` 真正可用（session 解析路由）。
- 可观测：本地记录归属变更。

**非目标**：替换 Chatwoot UI；新建人台；改平台协议；人工接管期 AI 发言。

## Capabilities

### New Capabilities
- `conversation-thread`: 跨窗口/通道的会话与归属模型。

### Modified Capabilities
- `human-handoff`: 归属每通道可答；Chatwoot 唯一人台；交还历史回灌。
- `outward-bot-handoff`: 转人工泛化到 adapter；主动请人接线。
- `social-bot-channels`: 入站写身份与归属；人工接管静音。
- `channel-identity`: 生产者落地。

## Impact

- `paas/db.js`（v136 threads/events、v137 thread_bridges）、`server/routes/bot-events.js`、`server/routes/bots.js`、`lib/conversation-thread.js`、`lib/chatwoot-bridge.js`、`lib/channel-identity.js`、`lib/handoff-mcp.js`；`fd-bot` Chatwoot adapter（human outgoing）。
- 验收：WeCom/Telegram 真跑 AI→请人→Chatwoot 指派→真人回复→原通道；接管期静音；交还不重述。
- 风险：双向同步幂等；平台发送窗口；Chatwoot AI 当前未启用。
