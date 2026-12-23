# agent-comm-center delta

## Purpose

交流中心：`agent_messages` 账本之上的看面与投递面——读 API 与平台页面让 agent 的交流可看、可搜、可按线程追、可看谁欠谁；通知先落账本再 fanout，IM 只是出口；resolved 的结论带锚晋升永忆。信封、状态机与 `agent_messages` 表仍是 `facet-agent-comm` 那一份，不新增第二张消息表。

## ADDED Requirements

### Requirement: 列表读面只读 agent_messages

`GET /api/agent-messages` MUST 只读 `agent_messages` 并返回 `{ok:true, count, messages}`（`createdAt` 倒序；`limit` 默认 50、最大 200）。过滤参数：`to`（`parseAddress` 合法地址，非法 → 400 `invalid_address`）；`state`（五态之一，非法 → 400 `invalid_state`）；`overdue=1`（未结且 `obligationOf(msg, now).overdue` 为真）；`thread=<id>`（同线程，按 `createdAt` 升序）；`q`（`title`/`body` 大小写不敏感子串，CJK 可用）。读面 MUST NOT 建表、复制数据或修改消息。

#### Scenario: 按地址与状态过滤

- **WHEN** 账本里有 3 条 `to=role:tide-steward` 的消息（1 条 open、1 条 acked、1 条 resolved）和 1 条 `to=user:owner` 的消息
- **THEN** `GET /api/agent-messages?to=role:tide-steward&state=open` 只返回那 1 条 open，且响应 `ok=true, count=1`

#### Scenario: overdue 只算欠账的未结项

- **WHEN** 账本里有 1 条 `dueAt` 已过的 open request、1 条 `dueAt` 未到的 open request、1 条已 resolved 的 request
- **THEN** `GET /api/agent-messages?overdue=1` 只返回第 1 条；resolved 与未到期的不出现

#### Scenario: 搜索与线程

- **WHEN** 账本里有一条 title 含「卡点」的 request 与它的两条 reply（同 threadId）
- **THEN** `GET /api/agent-messages?q=卡点` 命中根消息；`GET /api/agent-messages?thread=<threadId>` 返回 3 条且按 createdAt 升序

### Requirement: 单条与线程读面

`GET /api/agent-messages/:id` MUST 返回 `{ok:true, message, thread}`：`thread` 为同 `threadId` 的全部消息按 `createdAt` 升序；未知 id → 404 `{error:"not_found"}`。

#### Scenario: 点开一条消息看整条线程

- **WHEN** 用一条有两条 reply 的消息 id 调 `GET /api/agent-messages/:id`
- **THEN** 返回该消息与 3 条同线程消息（升序）；不存在的 id → 404 `not_found`

### Requirement: 看面动作走同一状态机

`POST /api/agent-messages/:id/ack`、`/resolve`（可带 `{note}` → `resolution`）与 `/reply`（带 `{body}`）MUST 复用 `store.transition` / `createEnvelope` 的同一状态机与信封校验，MUST NOT 直接改写 `state`。请求者地址为 `user:<email>`（未启用 auth 时 `user:owner`）；非法转移 → 409 `{error:"illegal_transition"}` 且不改存储。

#### Scenario: resolve 写审计字段

- **WHEN** 对一条 open 的 request 调 `POST /api/agent-messages/:id/resolve`，body 为 `{note:"已修"}`
- **THEN** 返回的消息 `state=resolved`、`resolution="已修"`、`resolvedBy` 非空；再次 resolve 同一 id → 409 `illegal_transition`

#### Scenario: reply 让父消息 answered

- **WHEN** 对一条 open 的 ask 调 `POST /api/agent-messages/:id/reply`，body 为 `{body:"这样办"}`
- **THEN** 返回 `reply`（`replyTo` 为父 id、`threadId` 与父相同、`to` 为父的 `from`、`form=notice`）且 `parent.state=answered`；该消息的 `thread` 含这两条

### Requirement: 看面需要登录态

`authEnabled` 为真且请求没有 `req.user` 时，`GET /api/agent-messages` 与任一 POST 动作 MUST 返回 401。

#### Scenario: 未登录被拒

- **WHEN** `authEnabled` 为真且请求没有 `req.user`
- **THEN** `GET /api/agent-messages` 与 `/ack`、`/resolve`、`/reply` 均返回 401

### Requirement: 交流中心页面可看可办

平台 web MUST 注册路由 `/comm`（「交流中心」）并在侧栏有入口。列表区 MUST 支持 `to` / `state` / `overdue` / `q` 过滤，展示 `form`、`state`、`priority`、`from`/`to`、`dueAt`、`occurrences`、`refs`；点击一条 MUST 调 `GET /api/agent-messages/:id` 展示线程；页面 MUST 提供 ack / reply / resolve 动作并在动作后重新拉取列表；数据 MUST 来自 `/api/agent-messages`，MUST NOT 写死假数据。

#### Scenario: 打开页面能看到账本里的消息

- **WHEN** 账本里有一条 `to=role:tide-steward` 的 open request，用户打开 `/comm` 并按地址过滤
- **THEN** 页面列出该消息（含 form/state/from/to/refs），点击后展示其线程；点 resolve 后重新拉取时该条 state 为 resolved

### Requirement: 通知先落账本再 fanout

`handleNotify`（`lib/notify-mcp-tool.js`）MUST 在调用 `deliver(...)` 之前把通知写成一条 `agent_messages` 行：`form=alert`、`to=topic:ops.alerts`、`title=[<event>] <payload 摘要>`、`refs` 含 `deliveryId` 与 `eventId`、`dedupeKey` 沿用入参 `dedupKey`。账本写入 MUST degrade-open：store 抛错时不阻塞 `deliver`，返回体带 `ledger:{ok:false,error}`；通道未配置或投递失败时账本行仍 MUST 存在。

#### Scenario: 无 IM webhook 时账本仍可读

- **WHEN** `MATTERMOST_WEBHOOK_URL` 未配置（im 通道 `not_configured`），调用 `handleNotify({event:"task.failed", payload:{taskId:"t1", error:"boom", stage:"gate"}})`
- **THEN** 调用不抛错；`agent_messages` 里有一条 `form=alert`、`to=topic:ops.alerts` 的消息；返回体 `delivery` 显示 im 未配置

#### Scenario: 同 dedupeKey 的通知不重复建行

- **WHEN** 用同一个 `dedupKey` 调 `handleNotify` 两次
- **THEN** `agent_messages` 中该 `dedupeKey` 只有 1 行，`occurrences=2`

#### Scenario: 账本故障不阻塞通知

- **WHEN** 注入一个 `insert` 抛错的 store
- **THEN** `handleNotify` 仍调用 `deliver`、不抛错，返回体带 `ledger.ok=false`

### Requirement: resolved 结论晋升永忆

`lib/agent-message-promote.js` MUST 提供 `promotionCandidate(msg)` 与 `promoteResolvedMessage(msg, deps)`。候选 MUST 满足：`form ∈ {request, ask, handoff, delegate}`、`state === "resolved"`、`resolution` 非空。晋升 MUST 通过永忆 `memory_write_page` 写一条 `type=note` 的页：`body` 含 resolution 与摘要，`metadata={source:"agent_messages", message_id, thread_id, form, refs, as_of}`。`facet msg resolve` 成功后 MUST 尝试晋升并在输出 JSON 带 `promotion` 字段；`facet msg promote <id>` MUST 可重试。

#### Scenario: 一次晋升与幂等

- **WHEN** 对一条 resolved 且 `resolution="已修"` 的 request 调 `promoteResolvedMessage`
- **THEN** 首次 `memory_write_page` 一次，参数 `metadata.message_id` 为该消息 id；再次调用不再写，返回 `{ok:true, skipped:"already_promoted"}`

#### Scenario: 非候选不写

- **WHEN** 对 `form=notice`、或 `state=open`、或 `resolution` 为空的消息调 `promoteResolvedMessage`
- **THEN** 返回 `{ok:false, skipped:"not_eligible"}`，不调用 `memory_write_page`

### Requirement: 晋升幂等与降级开放

晋升 MUST 幂等：写前用 `memory_query` 按 metadata 锚（`source=agent_messages` + `message_id`）判已存在则 skip。`CELL_MEMORY_*` 未配置、令牌或写入失败时 MUST 返回 `{ok:false, skipped|error}`，MUST NOT 抛错、MUST NOT 回滚 resolve。

#### Scenario: 未配置永忆不抛错

- **WHEN** `CELL_MEMORY_URL` 未设置
- **THEN** 返回 `{ok:false, skipped:"no_memory_config"}`；`facet msg resolve --note x` 仍成功且输出带 `promotion.skipped`