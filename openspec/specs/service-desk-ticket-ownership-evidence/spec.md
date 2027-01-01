# service-desk-ticket-ownership-evidence Specification

## Purpose
锁定 service-desk 蓝图故事 `us-sd-ticket-ownership` 的工单分工与跟进证据口径：会话转工单、指派与改派后的负责人收件箱归属，以及结单必须记录结论与操作者、拒绝静默关闭且重复结单幂等，均由 `scripts/test-service-desk-ticket-ownership.mjs` 以真实临时 SQLite 文件与真实 express 路由的回环 HTTP 调用复跑验证（场景 A1 / A2）。

## Requirements

### Requirement: 会话转工单并指派到人，未结单前在负责人收件箱中可见

service-desk 蓝图的 `us-sd-ticket-ownership` SHALL 提供从待跟进会话转工单并指派的真实链路：`facet/task-threads.js` 的 `assignTicket` 与 `facet/task-thread-routes.js` 的 `POST /api/tide/tasks/:id/thread/ticket/assign` 把会话转成一张带负责人与状态的工单（`status=assigned`、`assignee/agentRef`、`assignedBy`、`ticketId=sd_<id>`），线程所有者同步为负责人（`ownerKind=human`、`ownerRef`），并写一条 `ticket_assigned` 系统消息；未结单前该工单在负责人收件箱（`GET /api/tide/threads?assignee=<负责人>&open=1`）可见。

#### Scenario: 待跟进会话转工单并指派，未结单前在负责人收件箱中可见（A1）

- **WHEN** 运行 `node scripts/test-service-desk-ticket-ownership.mjs --story us-sd-ticket-ownership --scenario A1`
- **THEN** 退出 0：`POST .../ticket/assign` 返回 200，工单 `status=assigned`、`assignee=agent@servicedesk`、`assignedBy=lead@servicedesk`、`ticketId=sd_*`，线程 state `ownerKind=human` / `ownerRef=agent@servicedesk`；查看会话可见同一张工单与 `ticket_assigned` 系统消息；`GET /api/tide/threads?assignee=agent@servicedesk&open=1` 列出该工单，他人收件箱为空
- **AND** 改派到另一人时工单 id 不变、新负责人 open 收件箱可见；关闭服务与连接后从同一 SQLite 文件重开，工单状态与收件箱归属仍在；空会话 409 `thread_empty`、缺负责人 400 `assignee_required`，不静默建单

### Requirement: 结单必须有结论与操作者记录，不被静默关闭

`closeTicket` 与 `POST /api/tide/tasks/:id/thread/ticket/close` SHALL 只在提供非空结论与操作者记录时把工单置为 `closed`，并把结论与操作者写在工单行（`conclusion` / `closedBy` / `closedAt`）与会话 `ticket_closed` 系统消息上；空结论、空操作者、未知工单一律拒绝且工单保持原状态，重复结单幂等。

#### Scenario: 工单被结单后查看有结论与操作者记录（A2）

- **WHEN** 运行 `node scripts/test-service-desk-ticket-ownership.mjs --story us-sd-ticket-ownership --scenario A2`
- **THEN** 退出 0：空结论 400 `conclusion_required`、空操作者 400 `operator_required`、无工单 404 `ticket_not_found`，被拒绝的结单不改变工单状态也不追加 `ticket_closed` 消息
- **AND** 以认证写入人 `agent@servicedesk` 结单后返回 200：工单 `status=closed`、`conclusion` 为填写结论、`closedBy=agent@servicedesk`、`closedAt` 有值；查看会话可见同一 `ticketId` 与唯一一条 `ticket_closed` 系统消息（含结论与操作者）；结单后从负责人 open 收件箱消失，全量 / `status=closed` 收件箱保留结单记录；重复结单幂等（原结论/原操作者胜出、不追加第二条消息）；重开 SQLite 文件后结论与操作者记录仍在
