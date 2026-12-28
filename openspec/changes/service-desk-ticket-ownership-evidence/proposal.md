---
stories:
  - us-sd-ticket-ownership
---

# service-desk 故事证据：工单分工与跟进到底

## Stories

- us-sd-ticket-ownership

## Why

service-desk 蓝图的 `us-sd-ticket-ownership`（A1/A2）是 ready，但没有挂任何 change，
`openspec/changes/` 下也没有活跃/已归档的载体 change——Goal Loop 按 `links.changes` 为空
持续把它判成缺口，蓝图无法结算成 verified。

仓内已有可运行实现与基础单测（均已在 2026-12-29 基线 4bd46500 落地，本 change 不改产品代码）：

- `facet/task-threads.js`：`assignTicket`（会话 → 工单或改派，写 `status=assigned` /
  `agentRef` / `assignedBy` / `ticketId=sd_<id>`，线程 owner 同步为负责人，追加
  `ticket_assigned` 系统消息）、`closeTicket`（拒绝空结论 / 空操作者，写 `conclusion` /
  `closedBy` / `closedAt` 与 `ticket_closed` 系统消息，重复结单幂等）、`listThreads`
  （`assignee` + `openOnly` / `status` 收件箱过滤）。
- `facet/task-thread-routes.js`：`POST /api/tide/tasks/:id/thread/ticket/assign`、
  `POST /api/tide/tasks/:id/thread/ticket/close`、`GET /api/tide/threads`。
- 既有单测：`facet/task-threads.test.mjs` 与 `facet/task-thread-routes.test.mjs` 已覆
  A1/A2 的 store 与路由行为（2026-12-29 复跑 39/39 pass）。

缺的是把两条 Given/When/Then 变成可复跑、可被 `acceptance.yaml` 绑定的场景判据，
并把本载体 change 双侧登记到蓝图故事 `links.changes`。

## What Changes

1. 新增 `scripts/test-service-desk-ticket-ownership.mjs`：2 条场景判据（参数化探针，
   `--story us-sd-ticket-ownership --scenario A1|A2` 或 `--all`）。每条场景使用真实临时
   SQLite 文件（显式 `PLATFORM_ALLOW_SQLITE_TESTS` 测试夹具开关，不连线上 PG）+ 真实
   `registerTaskThreadRoutes` 挂载的 express + 回环 HTTP 调用，验证响应体、收件箱过滤、
   落盘后重开文件仍在；不是静态 grep，也不 mock 存储或路由。
2. 新增 `openspec/changes/service-desk-ticket-ownership-evidence/`：
   `.openspec.yaml`、`proposal.md`（frontmatter `stories:` + `## Stories`）、
   `acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`tasks.md` / `tasks.yaml`、
   `specs/service-desk-ticket-ownership-evidence/spec.md`。
3. `product-blueprints/service-desk.yaml`：为 `us-sd-ticket-ownership` 追加
   `links.changes: [service-desk-ticket-ownership-evidence]`（双侧登记），蓝图 version
   2→3 并在 `history` 追加本次修订说明；故事 `status` 保持 `ready`，不改故事正文与验收场景。

## 判据口径

- A1：待跟进会话 → `POST .../ticket/assign` 得 `status=assigned`、负责人 `assignee/agentRef`、
  操作者 `assignedBy`、`ticketId=sd_*`，线程 owner 同步为负责人；查看会话可见同一工单与
  `ticket_assigned` 系统消息；负责人 open 收件箱可见、他人不可见；改派保留同一 `ticketId`
  并移动收件箱归属；关闭连接后重开 SQLite 文件仍在。
- A2：空结论 / 空操作者 / 无工单分别被 400 `conclusion_required`、400 `operator_required`、
  404 `ticket_not_found` 拒绝且工单保持 `assigned`、无 `ticket_closed` 消息；以认证写入人
  结单后 `status=closed` 且工单行与会话 `ticket_closed` 系统消息都带结论与操作者；从 open
  收件箱消失、全量与 `status=closed` 收件箱保留；重复结单幂等；重开 SQLite 文件记录仍在。

## 非目标与诚实边界

- 不改产品实现（`facet/task-threads.js` / `facet/task-thread-routes.js`）与既有单测：
  本次是收尾取证，只在发现行为与场景不符时才应改代码（2026-12-29 实测全部通过，无需改）。
- 不把故事 `status` 手改成 `verified`——保持 `ready`，由 Tide gate/verdict 按归档证据结算。
- 不涉及线上生产实例；探针用临时 SQLite 夹具与回环 HTTP，真实依赖仅为 Node/express/
  better-sqlite3（随仓库依赖提供）。