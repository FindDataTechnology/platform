# Proposal

## Why

tide 的关键终态对 operator **零主动告知**——今晚整轮 CI 收敛就是靠人反复 `tide status` 轮询来跟进的。而通知基础设施早已完整：

- `notifications` 表（`db.js:1567`：source/ref_json/action_json/state/title/body）
- 通知存储 `createNotificationStore`（`lib/broadcast-store.js:161`）、cell 拉取循环 `broadcast-pull.js`（生产已挂载，`server.js:2780`）
- 读面双通道：`GET /api/notifications`（owner-scoped）+ owner inbox 的 `notification` lane（`server/owner-inbox.js:568` 已直读该表——**写行即自动透出，零读面改动**）

唯一缺的是生产者：`server/tide-dispatch.js`、`lib/wave-ledger.js`、`server/tide-conductor-loop.js` 全仓 grep "notif" 零命中；通知的 source 至今只有 "broadcast" 一种。

`notification-inbox` 规格的「人与 agent 共用一种通知形状」在 tide 域完全未兑现。

## What Changes

- **tide 终态通知生产者**：在任务进入三个终态时写一行 notifications——
  - `task.cancelled`（tide-task-cancel 落地后）
  - `task.blocked`（gate 判红）
  - gate pass 导致的 `done`
  - 形状：`{source: "tide", recipient_kind: "human", recipient_id: <owner>, ref_json: {kind: "tide-task", taskId, waveId, changeId, gateVerdict}, action_json: {endpoint, ...}, title, body, state: "unread"}`
  - action_json 指向既有只读端点（`/api/tide/tasks?change=` 或 fleet tasks），点开即达
- **只对终态发**：中间态（offered/leased/running/ready）一律不发，避免刷屏。
- **台账权威、通知尽力**：写通知失败 MUST NOT 回滚/阻断台账写；但失败 SHALL 留结构化 warn（`console.warn` 带 taskId + error），MUST NOT 静默吞掉。
- **inbox 零改动**：`readNotifications(user)` 已直读表，写行即显示。

## Capabilities

### New Capabilities

- `tide-terminal-notify`: tide 终态到 operator 通知箱的单向告知——三终态触发、通知行形状、台账权威语义、失败可见。

### Modified Capabilities

（无——`notification-inbox` 的形状要求全部沿用；本变更只新增生产者，不改表结构、不改读面。）

## Impact

- 代码：新增 `lib/tide-notify.js`（纯函数 `buildTideTerminalNotice(task, event, owner)` + 薄写函数）；调用点三处——`server/tide-dispatch.js`（blocked、done-with-gate-pass）、cancel 路径（随 tide-task-cancel 落地接线）、可选 `tide-conductor-loop.js`（wave 关闭汇总，二期）。
- 数据：`notifications` 表加行（source="tide"）；无 schema 变更。
- 测试：`lib/tide-notify.test.js`（形状、三终态触发、中间态不触发、写失败不回滚 + warn 可见）；dispatcher 集成测试一条。
- 风险：recipient 判定（local 模式 owner@local；hosted 模式取 fleet owner / 认证用户）——按模式注入，做成参数。
- 与在途关系：`tide-task-cancel` 提供 cancelled 终态与事件；`facet-board-hardening` 提供读面宿主。通知本身与两者解耦，可先行（blocked/done 两类今天就存在）。
