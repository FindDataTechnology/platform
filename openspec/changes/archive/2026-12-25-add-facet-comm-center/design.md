# Design: add-facet-comm-center — 账本之上补看面、投递与晋升

## 1. 问题与目标

`facet-agent-comm`（2026-12-24 03:49 合 main，`8eb5fdddcc`）把「一份信封 + 地址 + 7 种 form + 义务/期限 + 状态机 + dedupe」落成了 `agent_messages` 一张表，并接了 CLI 与 Tide 回合边界的未读收件箱注入。缺的是：

1. **看**：只有 CLI（`facet msg list|inbox|scan`），没有 HTTP 读面与页面，人看不见 agent 在说什么；`store` 不能按 thread 或子串查。
2. **办**：人无法在页面上 ack / reply / resolve。
3. **投递**：`handleNotify` → `notification-channels` → Mattermost webhook 是唯一出口；没有账本行，换 IM 就得改平台。
4. **沉淀**：resolved 的 `resolution` 留在表里；没有带锚的永忆 L1 note，重复卡点（`occurrences`）也不成经验。

目标：在**不改信封/状态机/表**的前提下，让 `agent_messages` 同时是交流中心的唯一事实来源：读 API 是它的投影，`/comm` 页面是它的人面，通知先写它再 fanout，resolved 结论带锚晋升永忆。

**非目标**：不做实时 IM/websocket（harness 回合制，pull inbox 是对的）；不新建第二张消息表（notification-inbox / broadcast / fleet escalate 仍可并存，后续逐个改成 adapter）；不把对话流灌进知库（知库只由 curator 写定稿页，另立 change）；不在本 change 删 Mattermost（已由 `retire-mattermost-native-delivery` 在 2026-12-24 合入 main 完成）。

## 2. 与世界级基准的对比（benchmark）

| | Slack / Mattermost / Matrix + bot | 本设计 |
|---|---|---|
| agent 身份 | 频道成员 / bot 账号，消息是聊天文本 | 地址 `user|agent|role|team|topic`，与 harness 会话解耦，不写短命 session/task id |
| 义务 | 无（谁该回、何时到期靠人记） | `obligationOf`：owed / dueAt / overdue 可判定；`occurrences` 去重聚合 |
| 读法 | websocket/常驻连接 | 回合边界 pull inbox（`renderRoleInboxPrompt`）+ 人类 HTTP 读面 + SSE 只给人 |
| 沉淀 | 聊天记录里翻 | resolved → 带 `message_id` 锚的永忆 L1 note；幂等、可 supersede |

选型结论：**不引入开源 IM**（Mattermost Agents 是频道插件、MindRoom 要 Matrix+自带 memory、均与永忆/单 PG 原则冲突）；UI 借现有 web 栈（React + Tailwind + `@finddatatechnology/facet-components`），不借 IM 底座。

## 3. 组件与数据流

```
agent / Tide 回合 ──facet msg / CLI──▶ agent_messages（唯一账本，shared 5432 facet 库 / 本地 sqlite 回退）
     │                                      │  ▲
     │                                      │  │ 读：GET /api/agent-messages（投影，不复制）
     │                                      ▼  │
     │                              server/routes/agent-messages.js ──▶ web /comm（CommCenterPage）
     │                                      ▲
     ├─ handleNotify ──▶ notify-ledger-bridge（先 insert form=alert to=topic:ops.alerts）──▶ deliver（原生 inbox / email / webhook 等 sink；Mattermost 已退役）
     └─ resolve ──────▶ agent-message-promote ──MCP memory_write_page──▶ 永忆 L1 note（metadata 有 message_id 锚）
```

### 3.1 读面 API（`server/routes/agent-messages.js` + `lib/agent-message-center.js`）

- 路由注册在 `server.js` 顶层（`registerAgentMessageRoutes(app, ctx)`），沿用 `/api/inbox` 的 `resolveUser` 约定（`req.user ?? (ctx.authEnabled ? null : owner)`），无用户 → 401。
- `lib/agent-message-center.js` 纯函数：`parseListQuery(qs)` → `{to, state, overdue, thread, q, limit}`（非法 address/state 给错误码）；`sortForList(messages)`（`createdAt` 倒序）；`assembleThread(messages)`。便于 `node --test` 无 IO 验证。
- `lib/agent-message-store.js` 只加两个查询（PG + sqlite 双后端）：`listThread(threadId)`、`searchMessages({q, to, states, limit})`（sqlite `LIKE`、PG `ILIKE`；q 用参数化，不拼字符串）。overdue 复用 `store.overdue(now)`（已有）再按 `to`/`q` 过滤，或新增 `listOverdue({to, q, limit})`——二选一，以纯函数可测为准。
- 动作接口不重写状态机：直接调用 `store.transition(id, "acked"|"resolved", {by, now, note})` 与 `createEnvelope({... replyTo, threadId, to: parent.from, from: by})` + `store.insert`（与 `scripts/agent-msg.mjs` 的 `reply` 分支同逻辑，抽到 `lib/agent-message-center.js` 供 CLI 与路由复用，避免两套）。
- 操作者地址：`by = user:<email>`（`req.user.email`），本地无 auth 用 `user:owner`。

响应形状（与 CLI 的 JSON 同风格）：

```
GET  /api/agent-messages?to=&state=&overdue=1&thread=&q=&limit=  → {ok:true, count, messages:[...]}
GET  /api/agent-messages/:id                                      → {ok:true, message, thread:[...]}
POST /api/agent-messages/:id/ack                                  → {ok:true, message}
POST /api/agent-messages/:id/resolve  {note?}                     → {ok:true, message}
POST /api/agent-messages/:id/reply    {body}                      → {ok:true, reply, parent}
```

错误：400 `{error:"invalid_address"|"invalid_state"|"invalid_limit"}`；404 `{error:"not_found"}`；409 `{error:"illegal_transition"}`（来自 `AgentMessageError.code` 的映射）。

### 3.2 交流中心页面（`web/src/pages/CommCenterPage.tsx`，路由 `/comm`）

- `web/src/App.tsx` 加 `lazy(() => import("@/pages/CommCenterPage"))` 与 `<Route path="/comm" ... />`；`Sidebar` 加入口（`交流中心`），不挤占既有导航族。
- 结构：顶栏（收件箱 / 主题 / 欠账 / 搜索切换 + 地址输入）；左列表（form/state/priority 徽章、from→to、due、occurrences）；右线程详情（`GET /api/agent-messages/:id` 的 `message + thread`，refs 渲染为 `task:`/`change:`/`sha:`/url 链接）；线程内 ack / reply / resolve 表单；动作后重新 `GET /api/agent-messages`。
- 只用 `@finddatatechnology/facet-components` 的新原语（design-lint 的 frozen-old-primitive 会拦 `@/components/ui/*` 新引用）；不引入新状态库，沿用页面内 `useState/useEffect` + `fetch`。
- 页面测试：`test/agent-comm-center-page.test.mjs` 静态断言路由注册 + 调 `/api/agent-messages` + 收件箱/主题/欠账/搜索入口 + 无写死数组；`node scripts/design-lint.mjs` 绿。

### 3.3 通知先落账本（`lib/notify-ledger-bridge.js`）

- `handleNotify` 在 `routed.channels` 算出之后、`deliver(message, channels)` 之前调用 `recordNotifyInLedger(message, {store?})`：
  - 地址：`from: "agent:notify"`，`to: "topic:ops.alerts"`（后续可配 `NOTIFY_LEDGER_TO`）；
  - `form: "alert"`（默认 obligation ack 30m / high），`title: "[<event>] <payload.summary|payload.title|payload.error|customType>"`（截断 200 字符），`body` 为 payload 的 JSON 摘要（≤2000 字符），`refs: ["delivery:<message.id>", "event:<published.eventId>"]`（`eventId` 由 handleNotify 在 `bus.publish` 后已有）；
  - `dedupeKey`: `message.dedupKey`（无则 `notify:<message.id>`，不合并）。
  - store 取 `openAgentMessageDb()` 的默认单例（与 CLI/其他调用同库），注入缝 `{store}` 供测试。
- 返回 `{ok:true, messageId}` 或 `{ok:false, error}`；**永不 throw**。`handleNotify` 把结果放进返回体 `ledger` 字段（`{ok, messageId?|error?}`）。
- 不在 `lib/notification-channels` 层写账本：那里是所有 transport 的 fanout（inbox/ws/sse/email/webhook），写一次会在多个 channel 下重复；`handleNotify` 是 agent 通知的统一入口。广播 puller 的 `channels.im` 暂不动（另立 adapter），本 change 只收口 `handleNotify`。

### 3.4 晋升永忆（`lib/agent-message-promote.js`）

- `promotionCandidate(msg)`：返回 `null` 或 `{title, body, metadata}`。规则硬编码：`form ∈ {request, ask, handoff, delegate}` && `state==="resolved"` && `resolution` trim 非空。
  - `title`: `[交流中心] <msg.title>`（截断 80）；
  - `body`: `resolution` + 空行 + `from → to` + `thread` + refs 列表（≤4000）；
  - `metadata`: `{source:"agent_messages", message_id: msg.id, thread_id: msg.threadId, form: msg.form, refs: (msg.refs||[]).slice(0,8), as_of: new Date(now).toISOString()}`（只放 scalar/array-of-scalar，符合 `memory_write_page.metadata` 约束）。
- `promoteResolvedMessage(msg, deps)`：
  - 非候选 → `{ok:false, skipped:"not_eligible"}`；
  - `config = cellMemoryConfig(env)` 无 → `{ok:false, skipped:"no_memory_config"}`；
  - 幂等：`memory_query({q: msg.id, filter:{metadata:{source:"agent_messages", message_id: msg.id}}})` 有结果 → `{ok:true, skipped:"already_promoted"}`；
  - 写：`memory_write_page({type:"note", title, body, metadata})` → `{ok:true, page}`；任何异常 → `{ok:false, error}`（不抛）。
  - 默认 `memory` client 用 `@modelcontextprotocol/sdk` 的 `StreamableHTTPClientTransport`（现成模式：`memory-promote.js` 的 `readMemoryPage`）连 `${cfg.url}/mcp`，令牌 `personTokenFor(cfg, ownerEmail)`（`server/observe-tap.js` 同款）；ownerEmail 取 `env.FACET_OWNER_EMAIL || env.NOTIFY_OWNER_EMAIL || "owner@local"`。`deps.memory` 注入缝：测试用假 client（记录 calls），不连网。
- 接线：`scripts/agent-msg.mjs` 的 `resolve` 分支在 `store.transition` 成功后调用（不 await 抛错照旧 catch），输出 JSON 加 `promotion`；新增 `promote <id>` 子命令（读消息 → `promoteResolvedMessage`）。`facet/cli/facet.js` 的 COMMANDS 目录补 `promote` 子命令说明。
- 为什么不是「永忆轮询/自动扫表」：晋升是写路由，靠调用点（resolve）+ 可重试 CLI 命令，简单、幂等、无需常驻任务；后续需要批量补账时再用 `facet msg promote --scan`（另立）。

## 4. 文件改动清单

| 文件 | 动作 |
|---|---|
| `lib/agent-message-store.js` | + `listThread`、`searchMessages`（PG/sqlite 同语义） |
| `lib/agent-message-center.js` | 新：`parseListQuery`、`sortForList`、`assembleThread`、`buildReplyEnvelope`（CLI/路由共用） |
| `server/routes/agent-messages.js` | 新：`registerAgentMessageRoutes(app, ctx)` |
| `server.js` | 注册路由 |
| `web/src/pages/CommCenterPage.tsx` | 新：交流中心页 |
| `web/src/App.tsx`、`web/src/components/Sidebar.tsx` | 路由 `/comm` + 入口 |
| `lib/notify-ledger-bridge.js` | 新：`recordNotifyInLedger` |
| `lib/notify-mcp-tool.js` | `handleNotify` 调 bridge、返回 `ledger` |
| `lib/agent-message-promote.js` | 新：`promotionCandidate`、`promoteResolvedMessage` |
| `scripts/agent-msg.mjs`、`facet/cli/facet.js` | resolve 后晋升、`facet msg promote` 子命令 |
| 测试 | `lib/agent-message-center.test.mjs`、`server/routes/agent-messages.test.mjs`、`lib/notify-ledger-bridge.test.mjs`、`lib/notify-mcp-tool.test.js`（扩）、`lib/agent-message-promote.test.mjs`、`scripts/test-agent-msg.mjs`（扩）、`test/agent-comm-center-page.test.mjs` |

## 5. 风险与回滚

- **双重写账（账本 + 原通知 store）**：本 change 只增不改既有 inbox/notification 行，无破坏；若要回滚，恢复 `handleNotify` 时删掉 bridge 调用即可（账本行留在表里不伤）。
- **`q` 搜索性能**：`agent_messages` 量级目前为个位数千行，`ILIKE '%q%'` 可接受；后续超量再上 `pg_trgm` 索引（列进 next）。
- **MCP 令牌/网络失败**：promotion degrade-open，失败只写日志/`promotion.error`，不影响 `resolve` 成功（与 `observe-tap` 同契）。
- **权限**：读 API 沿用登录态即可（owner-only 语义）；`/comm` 不对外暴露，不进客户空间。
- **回滚闸**：`FACET_NOTIFY_LEDGER=0` 关掉 notify bridge 写（零写）；`FACET_MSG_PROMOTE=0` 关掉 resolve 自动晋升；读面与页面无副作用可留。

## 6. 与其他能力面的边界

- 永忆（`yongyi-memory`）：本 change 只写「带锚 L1 note」，不改永忆内核/召回；记忆注入仍走 `fleet-turn-memory` / digest。
- 知库（`zhiku-*`）：不在此 change；后续由 curator 从交流中心已定稿的结论写 Markdown 页（带 `message_id` 锚），从 `machine-confirmed` 起。
- 智语（`zhiyu-communication`）：面向客户/团队的人×多智能体房间，与内部交流中心共享 `agent-communication` 平台蓝图（2026-12-24 拆蓝图后）但可见性边界分开，不共用客户房间数据。

## 实现后注记（2026-12-25 特殊流程直接接管落地）

- 与 2026-12-24 整体方案对齐：平台蓝图已拆为 `product-blueprints/agent-communication.yaml`（本 change 关联 `us-zc-agent-comm-center` / `us-zc-comm-ledger-first`），`retire-mattermost-native-delivery` 已合 main，因此通知桥的通道口径改为当前原生通道（inbox / email / webhook 等），测试用未配置的 `email` 通道验证 `not_configured` 降级。
- 评审返修已并入本次实现：`CommCenterPage` 的 `canReply` 与 `TRANSITIONS` 同口径（仅 `open` 可 reply，`acked`/`answered` 不再渲染会被 409 拒的表单）；列表列新增 `refs` 列满足 `spec.md` 列表区展示 refs；`store.reply()` 把「插入 reply + 父消息置 answered」放进同一事务，路由与 CLI 共用 `buildReplyEnvelope()`；`recordNotifyInLedger` 等待 `store.insert()`；Sidebar `comm` 入口按 slug 去重且位置固定在末尾；`from/to` 地址对象统一经 `formatAddr()` 渲染为 `kind:id`。
- 用户可见面实测：本地以临时 `FACET_ROOT`/`PLATFORM_DATA_DIR` 起 `node server.js`（PORT=3197）→ `POST /api/agent-messages/:id/reply` → `resolve` → `q` 搜索 → `acked` 再 reply 返回 409，`/comm` 在 headless Chrome 中渲染出消息列表与 `role:tide-worker → role:tide-steward`（无 `[object Object]`）。
