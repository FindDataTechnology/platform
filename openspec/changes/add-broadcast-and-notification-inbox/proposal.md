# Proposal

## Why

平台能「一对一」说话（`bot-relay` 发一条到指定通道、`outward-bot-handoff` 交给一个人），但**没有任何办法把一条消息发给一群人**。

这挡住的不是一个功能，是一类工作：给某个组织的所有客户发变更通知、给某个业务角色发政策更新、给所有值班 agent 发系统事件。今天这些只能靠人一个个私聊，或者写一次性脚本，没有台账、没有配额、没有权限约束。

同时，收件人正在从「人」变成「agent」。已有事实：

- `scheduled-task-notifications` 只覆盖「定时任务 → 会话属主本人」，且微信订阅消息在 spec 里明确写着「planned, not implemented」。
- `bot-relay` 做对了所有安全的事（按名字寻址、限速、长度上限、台账不存正文），但寻址单位是**通道**，一个通道只对应一个(平台, chat key)。
- `owner-inbox` 是**只读聚合**，spec 明确禁止它新增写入路径。
- `agent-turn-contract` 的 `source=event` 已经是现成的 agent 唤醒入口。

所以缺的不是「再写一条发送逻辑」，是**「一条消息 → 一群收件人」这一维**，以及让收件人（无论人或 agent）能以同一形状消费它。

## What Changes

- 新增**广播**：一次调用解析受众（`org` / `role` / `userIds` / `all`），展开成收件人集合，逐人投递。
- 新增**通知收件箱**：一条持久化的通知记录，同时服务于人和 agent。每条通知带结构化 `ref`（指向真实对象）与可选 `action`（agent 可直接执行的工具 + 参数）。
- 通知**并入既有的 `/api/inbox` 聚合读面作为一个新 lane**，不新建页面：web、安卓、iOS、小程序（`miniapp/pages/inbox`，已存在）自动同时可见。
- 新增**分发模型**：中心只写「广播记录」，各 cell 用 cursor **拉取**（pull），不在中心维护 cell 地址与存活状态。
- 新增 **agent 侧消费面**：`notify_inbox_list` / `notify_inbox_act` 两个工具，让 agent 能读并执行通知里的 action。
- 新增**唤醒分级**：`wake: none(默认) | batch | immediate`。广播默认不唤醒 agent——否则一次群发就是 N 次回合、N 倍 token。
- **复用而不新建**：限速/长度/台账复用 `bot-relay` 的规则；合规闸复用 `gateOutboundMessage`；未读语义复用 `scheduled-task-notifications` 的派生规则；agent 唤醒复用 `source=event`。

**不改动**：`bot-relay`（一对一那条路保持原样）、`owner-inbox`（只读聚合的边界不动）、`scheduled-task-notifications`（它管定时任务→本人，本 change 管广播→群体，两者并存）。

## Capabilities

### New Capabilities

- `broadcast-delivery`: 把一条消息投递给一群收件人。包含：受众解析（组织/角色/显式列表/全体）、广播记录与逐人投递的分层、分发模型（pull + cursor）、配额与台账、权限门槛。这条能力不关心收件人拿到之后做什么。
- `notification-inbox`: 收件人侧的消息收件箱，人与 agent 共用同一形状。包含：通知记录结构（`ref` / `action` / `state`）、未读语义、agent 工具面的读取与执行、以及「人看到链接、agent 看到可调用的工具」这一双重消费。

### Modified Capabilities

无。`bot-relay` 的契约（按名字寻址一个通道）与广播（按受众寻址一群人）是不同粒度，不构成修改；`scheduled-task-notifications` 的收件人是「会话属主」，广播的收件人是「受众集合」，两者边界不重叠。

## Impact

- 新增 `lib/broadcast-audience.js`（纯函数，受众解析）、`lib/broadcast-delivery.js`（投递编排）。
- 新增 `server/routes/broadcast.js`（广播 API，admin-gated）。
- 新增 `server/notify-mcp.js`（agent 工具面，与 `input-request-mcp.js` / `handoff-mcp.js` 同形）。
- 新增 DB 迁移：`broadcasts`（广播记录 + cursor 用）、`notifications`（收件箱）。
- `server/owner-inbox.js` 新增 `notification` lane（现有 7 个 lane 之后第 8 个），`LANE_IDS` 追加一项；读面仍是只读，通知的写入发生在广播投递侧，不在这里。
- 三端零改动即获得通知可见性：`miniapp/src/pages/inbox/index.tsx` 已在读 `/api/inbox`，web 的 InboxPage 同源。
- 网关：新增 `GET /api/broadcast/pending?since=<cursor>`（cell 反向拉取，复用 `GATEWAY_INTERNAL_URL` 这条已有通路）。
- cell：新增一个定时拉取（复用已有 cron/心跳机制），拉到即落本地 `notifications`。
- **外部通道依赖**：邮件需要真实 SMTP。实测两个事实：① paas 侧 `SMTPServer=localhost:10025` 是空壳；② **Logto 实例没有任何 SMTP 配置**（`logto_configs` 只有 adminConsole/oidc 等键，容器 env 里 `smtp` 命中 0）。因此 P4 的邮箱通道需要新的发信凭据，且本 change 选择配在 **paas**（只影响通知，不动身份系统的登录取证流程）。IM 走 `sendThrough`。
- 不影响 `owner-inbox` 的既有 7 个 lane 与其「不新增写入路径」的纪律——通知 lane 只读本地 `notifications` 表。
- 不影响：`bot-relay` 的一对一路径、`owner-inbox` 的只读聚合、`scheduled-task-notifications` 的定时任务未读语义。