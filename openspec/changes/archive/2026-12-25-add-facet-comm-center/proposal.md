---
lane: deep
stories: [us-zc-agent-comm-center, us-zc-comm-ledger-first]
---

# Proposal: add-facet-comm-center — 交流中心：agent 交流账本的看面、投递与晋升

## Stories

- `us-zc-agent-comm-center`：agent 交流有账本，人和值守有一个能看的面（读 API + /comm 页面 + 搜索/线程/欠账 + resolved 结论晋升永忆）。
- `us-zc-comm-ledger-first`：通知先写交流账本，IM 只是出口（handleNotify 先落 agent_messages 再 fanout；Mattermost 可下线）。

## Why（2026-12-24）

- **缺口（实测）**：`facet-agent-comm`（今天 03:49 合 main，`8eb5fdddcc`）已立起账本：`agent_messages` 一张表、统一信封 `facet-agent-message/v0`、7 种 form 及义务/期限/状态机、dedupe 聚合（`occurrences`）、`facet msg` CLI、Tide 回合边界未读收件箱注入、值守 `agentInbox`。但只有 CLI 读面：没有 HTTP 读 API、没有页面、没有搜索（`store` 只有 `listInbox/listAll/overdue`，不能按 thread 或子串查），人看不见；`overdue` 只有 CLI `scan` 能看。
- **通知仍以 Mattermost 为唯一出口**：`lib/notify-mcp-tool.js#handleNotify` → `lib/notification-channels` → `lib/mattermost-notify.js` initial webhook。Mattermost 只是 IM sink，无账本语义；2026-12-24 06:20 实测 `mattermost-postgres-0` 处于 `ErrImagePull`（108 分钟、439 次重试），数据面不可用；资源账 3 workload + 1 日跑 CronJob，limits 2.8 核 / 2.56Gi、PVC 22Gi，Entry 档全局历史 10,000 条上限。它只承接告警/通知，不承载 agent 交流。
- **永忆/知库断点**：resolved 的 `resolution` 留在 `agent_messages` 里，没有带锚晋升永忆（`memory_write_page` 的 metadata 没有 `message_id` 锚）；`occurrences ≥ 3` 的重复卡点也不会变成经验。
- **为什么现在**：账本刚合入、还没有第二个消费面；读面/投递/晋升一起收口，Mattermost 下线才有前提。上游 `us-facet-agent-comm` 是这条能力线的底座，本 change 把它从「机制」补成「可看的交流中心」。
- **世界级判据（benchmark）**：frontier = Slack / Mattermost / Matrix 等 IM 里的 agent 只是频道里的 bot 客人（没有统一信封、义务与期限、跨会话欠账判定）；gap = 我们已有唯一账本与义务语义，但缺看面、搜索与出口收敛；lead_criterion = 每一条 agent 请求在 `/comm` 可看、可搜、可按线程追、可判谁欠谁；通知先入账本、关掉任一 IM 出口仍可读；resolved 结论带 `message_id` 锚晋升永忆。
- **非目标**：不做实时 IM/websocket 聊天（harness 回合制，pull inbox 是对的形态）；不改 `agent_messages` 信封/状态机/表结构（除新增只读查询）；不把对话流灌进知库；不在本 change 下线 Mattermost（看面验收后另走部署 fix）。

## What Changes

1. **读面 API + store 只读查询**：`lib/agent-message-store.js` 增 `listThread(threadId)` 与 `searchMessages({q, to, states, limit})`；新增 `lib/agent-message-center.js`（查询参数校验/归一：to 走 `parseAddress`、state 五态、overdue=1、q、thread、limit 默认 50 最大 200）；新增 `server/routes/agent-messages.js`：`GET /api/agent-messages`（过滤 + 倒序）、`GET /api/agent-messages/:id`（返回 `message` + 同 thread 升序 `thread`）、`POST /api/agent-messages/:id/{ack,resolve,reply}`（复用 `store.transition` 同一状态机；reply 生成 `replyTo` 子消息、父置 answered）；`server.js` 注册路由；沿用 `/api/inbox` 的登录态校验（未登录 401）。
2. **交流中心页面**：`web/src/pages/CommCenterPage.tsx` + `web/src/App.tsx` 注册 `/comm` 路由；`web/src/components/Sidebar.tsx` 入口「交流中心」；看全量流（to/state/overdue/q 过滤）、按题材/主题看、线程详情、搜索框、欠账面板、ack/reply/resolve 动作；所有数据读 `GET /api/agent-messages`（不写死假数据、不另建 store）。
3. **通知先落账本**：新增 `lib/notify-ledger-bridge.js`（`recordNotifyInLedger(message, {store, now})` → `createEnvelope({from:"agent:notify", to:"topic:ops.alerts", form:"alert", title:"[<event>] <摘要>", refs:[...], dedupeKey})` + `store.insert`）；`lib/notify-mcp-tool.js#handleNotify` 在 `deliver(...)` **之前**调用；账本写失败 degrade-open（不阻塞 deliver，返回值带 `ledger:{ok:false,error}`）；通道未配置/失败仍留账本行。
4. **resolved 结论晋升永忆**：新增 `lib/agent-message-promote.js`：`promotionCandidate(msg)`（`form ∈ request|ask|handoff|delegate` 且 `state=resolved` 且 `resolution` 非空）、`promoteResolvedMessage(msg, deps)`（通过 `memory_write_page` 写 L1 note，`metadata={source:"agent_messages", message_id, thread_id, form, refs, as_of}`，幂等：先在 `memory_query` 按 metadata 锚判已存在则 skip；`CELL_MEMORY_*` 缺失或写失败 → degrade-open 返回 `{ok:false, skipped|error}` 不抛）；`scripts/agent-msg.mjs`：`resolve` 成功后尝试晋升并输出 `promotion`，新增 `facet msg promote <id>` 重试入口；`facet/cli/facet.js` 的命令目录补 `promote`。

## 判据（负例自证）

- `GET /api/agent-messages?state=open` 不再返回 resolved/expired；`overdue=1` 不再返回未到期或已结项（忽略 obligation 的实现在此红）。
- `GET /api/agent-messages/:id` 的 `thread` 含根 + 全部 reply 且升序；未知 id → 404；非法 `to` → 400。
- `POST /api/agent-messages/:id/resolve` 对 `expired` 消息 → 409，不改行（绕开状态机直接改 state 的实现在此红）。
- `handleNotify` 在通道未配置（无 `MATTERMOST_WEBHOOK_URL`）时仍落一条 `form=alert` 账本行；账本 store 抛错时 `deliver` 仍执行（先 deliver 后写账本、或账本失败抛错的实现在此红）。
- 同 `dedupeKey` 的两次 notify → 账本只有 1 行且 `occurrences=2`。
- 晋升：resolved 且带 `resolution` 的 request → 一次 `memory_write_page`（metadata 带 `message_id`）；再次晋升 → 0 次新写（skip exists）；未 resolved/no resolution → 不写；`CELL_MEMORY_*` 未设 → 不抛、返回 skipped。
- 页面 `/comm` 存在且调 `/api/agent-messages`（写死假数据的实现在此红）；`node scripts/design-lint.mjs` 绿。