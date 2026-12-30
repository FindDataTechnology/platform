# service-desk-seamless-handoff-evidence Specification

## Purpose
锁定 service-desk 蓝图故事 `us-sd-seamless-handoff` 的无缝转人工证据口径：有客服在线时把会话转给该客服并携带完整历史、AI 静默且客户无需重述；无客服在线时如实告知等待并登记异步工单、不假接手，过期心跳不算在线、上线认领后才转为 `assigned`。两条口径均由 `scripts/test-service-desk-seamless-handoff.mjs` 以真实临时 SQLite 文件与真实 express 路由的回环 HTTP 调用复跑验证（场景 A1 / A2）。

## Requirements

### Requirement: agent 接待转人工后客服台会话携带完整历史，客服从上下文继续

`requestHandoff` 与 `POST /api/tide/tasks/:id/thread/handoff` SHALL 在存在在线客服（presence 心跳窗口内）时把工单置为 `assigned` 并分配给该客服（`agentRef`、`ticketId=sd_<id>`），线程 owner 同步为 `human`/该客服并追加 `handoff_assigned` 系统消息；转接不复制、不丢弃已有消息，客服台经 `GET .../thread?all=1` 取得转接前完整历史，客服在会话内回复落到同一线程且 AI 静默，重复请求转人工幂等。

#### Scenario: 多轮对话后转人工，客服台携带完整历史并从上下文继续（A1）

- **WHEN** 运行 `node scripts/test-service-desk-seamless-handoff.mjs --story us-sd-seamless-handoff --scenario A1`
- **THEN** 退出 0：空会话 409 `thread_empty`；客户与 agent 两轮真实往返后历史为 4 条（human/ai 顺序与正文确定）；客服心跳后 `GET /api/tide/service-desk/agents` 列出 `agent@servicedesk`；客户 `POST .../thread/handoff` 返回 200 `mode=assigned`、`status=assigned`、`agentRef=agent@servicedesk`、`ticketId=sd_*`（与 `handoff.ticketId` 一致）、`historyCount=4`、state `ownerKind=human`/`ownerRef=agent@servicedesk`
- **AND** 客服台 `GET .../thread?all=1` 的 `handoff/ticket` 为 `assigned` 指向该客服，前 4 条消息与转接前 `[kind, body]` 逐条相同，第 5 条为 `handoff_assigned` 系统消息（带 `ticketId`、`agentRef`、`historyCount=4`）；客服在会话内回复返回 202 `reply.state=none`/`reason=handoff_assigned`，AI 回合数保持 2 不再增加，最后一条为 `kind=human`/`author=agent@servicedesk` 的人工回复，state 仍为 `human`/`agent@servicedesk`；客户侧同一会话看到相同完整历史与人工回复
- **AND** 重复 `POST .../thread/handoff` 返回 `duplicate=true`、同 `ticketId` 且不追加消息；关停服务与连接后从同一 SQLite 文件重开，`handoff` 仍为 `assigned`/`agent@servicedesk`/同 `ticketId`，全部历史（含人工回复）与 `ownerKind=human` 仍在

### Requirement: 无客服在线时明确告知等待或转异步工单，不假装已有人接手

`requestHandoff` SHALL 在在线窗口内无客服心跳时记录 `waiting` 异步工单（`ticketId=sd_<id>`、`agentRef=null`），把线程 owner 置为 `unassigned`，并写 `handoff_waiting` 系统消息如实告知没有客服在线、已登记异步工单；等待期间追问不触发 AI 且不挂到人类名下，过期心跳不算在线，客服上线认领后才转为 `assigned` 并保留完整历史。

#### Scenario: 无客服在线时请求转人工，如实告知等待/异步工单且不假接手（A2）

- **WHEN** 运行 `node scripts/test-service-desk-seamless-handoff.mjs --story us-sd-seamless-handoff --scenario A2`
- **THEN** 退出 0：两轮对话后 `GET /api/tide/service-desk/agents` 为空；`POST .../thread/handoff` 返回 202 `mode=waiting`、`status=waiting`、`ticketId=sd_*`、`historyCount=4`、state `ownerKind=unassigned`/`ownerRef=null`、`handoff.agentRef=null`；会话前 4 条消息与转接前 `[kind, body]` 逐条相同，第 5 条为 `handoff_waiting` 系统消息（正文含「没有客服在线」「异步工单」与 ticketId），会话内不存在 `handoff_assigned` 假通知
- **AND** 收件箱 `GET /api/tide/threads` 中该会话 `handoff.status=waiting`、同 `ticketId`、`handoff.agentRef=null`、`ownerKind=unassigned`；等待期间客户追问返回 202 `reply.state=none`/`reason=handoff_waiting`，AI 回合数保持 2 不再增加，state 仍为 `unassigned` 且工单仍 `waiting`
- **AND** 心跳后推进时钟超过 `AGENT_ONLINE_WINDOW_MS` 则 `GET .../agents` 为空，此时请求转人工仍返回 202 `waiting` 且 state `ownerKind=unassigned`/`ownerRef=null`/`handoff.agentRef=null`（过期心跳不假接手）；客服重新上线后 `POST .../thread/claim` 返回 200，state 与工单均 `assigned` 到 `agent@servicedesk` 且 `ticketId` 不变，前 4 条历史保持原样并落地 `handoff_claimed` 消息；关停后从同一 SQLite 文件重开，工单 `assigned`/`agent@servicedesk` 与 `handoff_waiting`/`handoff_claimed` 记录仍在
