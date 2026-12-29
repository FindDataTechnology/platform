---
stories:
  - us-sd-seamless-handoff
---

# service-desk 故事证据：agent 接待无缝转人工

## Stories

- us-sd-seamless-handoff

## Why

service-desk 蓝图的 `us-sd-seamless-handoff`（A1/A2）是 ready，但没有挂任何 change，
`openspec/changes/` 下也没有活跃/已归档的载体 change——Goal Loop 按 `links.changes` 为空
持续把它判成缺口，蓝图无法结算成证据完备。

仓内已有可运行实现、界面与基础单测（均已在 2026-12-29 基线 e3d649d983 落地，本 change 不铺新功能）：

- `facet/task-threads.js`：`heartbeatAgent` / `listOnlineAgents`（带 `AGENT_ONLINE_WINDOW_MS`
  过期窗口的在线心跳）、`requestHandoff`（有客服在线 → `assigned` 交给该客服并写
  `handoff_assigned` 系统消息；无客服在线 → `waiting` 异步工单、owner 置 `unassigned` 并写
  `handoff_waiting` 如实告知）、`resolveHandoff`（认领等待工单 → `assigned` 并写
  `handoff_claimed`）、`returnHandoff`（交还 AI）、`listAllMessages`（一次读完完整历史）。
- `facet/task-thread-routes.js`：`POST /api/tide/tasks/:id/thread/handoff`、
  `POST /api/tide/tasks/:id/thread/claim`、`POST /api/tide/tasks/:id/thread/release`、
  `GET /api/tide/tasks/:id/thread?all=1`（完整历史）、`POST /api/tide/service-desk/presence`
  与 `GET /api/tide/service-desk/agents`（在线客服）；转人工生效后 AI 回合静默
  （`reply.state=none`，`reason=handoff_waiting|handoff_assigned`），在途 AI 回合落定也不覆盖转接。
- 界面：`facet/web/src/TaskThreadPanel.tsx` 用 `?all=1` 取完整历史并提供转人工按钮与状态提示；
  `facet/web/src/ThreadInbox.tsx` 打开时维持 presence 心跳并在收件箱显示 waiting/assigned 标记。
- 既有单测：`facet/task-threads.test.mjs` 与 `facet/task-thread-routes.test.mjs` 已覆
  A1/A2 的存储与路由行为（2026-12-29 复跑 39/39 pass）。

缺的是把两条 Given/When/Then 变成可复跑、可被 `acceptance.yaml` 绑定的场景判据，并把本载体
change 双侧登记到蓝图故事 `links.changes`。同时探针暴露出 `requestHandoff` 的 `assigned` 分支
缺少与 `waiting`/duplicate 分支一致的顶层 `ticketId`（只有 `handoff.ticketId`），本 change 顺手
补齐并加断言钉住。

## What Changes

1. 新增 `scripts/test-service-desk-seamless-handoff.mjs`：2 条场景判据（参数化探针，
   `--story us-sd-seamless-handoff --scenario A1|A2` 或 `--all`）。每条场景使用真实临时
   SQLite 文件（显式 `PLATFORM_ALLOW_SQLITE_TESTS` 测试夹具开关，不连线上 PG）+ 真实
   `registerTaskThreadRoutes` 挂载的 express + 回环 HTTP 调用，验证真实响应、完整历史、
   在线心跳与过期、收件箱状态及落盘后重开文件仍在；不 mock 存储或路由。
2. 开发中发现并修复：`facet/task-threads.js` 的 `requestHandoff` 在 `assigned` 分支补顶层
   `ticketId: handoff.ticketId`（与 `waiting` / duplicate 分支一致）；`facet/task-threads.test.mjs`
   与 `facet/task-thread-routes.test.mjs` 各补一条断言钉住该契约，不改任何既有语义。
3. 新增 `openspec/changes/service-desk-seamless-handoff-evidence/`：
   `.openspec.yaml`、`proposal.md`（frontmatter `stories:` + `## Stories`）、
   `acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`tasks.md` / `tasks.yaml`、
   `specs/service-desk-seamless-handoff-evidence/spec.md`。
4. `product-blueprints/service-desk.yaml`：为 `us-sd-seamless-handoff` 追加
   `links.changes: [service-desk-seamless-handoff-evidence]`（双侧登记），蓝图 version
   3→4 并在 `history` 追加本次修订说明；故事 `status` 保持 `ready`，不改故事正文与验收场景。

## 判据口径

- A1：客户与 agent 两轮真实往返（`reply:true` 走 runTurn 桩，4 条消息）→ 客服在线心跳
  （`POST /api/tide/service-desk/presence`，`GET .../agents` 可见）→ 客户 `POST .../thread/handoff`
  返回 200 `mode=assigned`、`agentRef=agent@servicedesk`、`historyCount=4`、`ticketId=sd_*`、
  state `ownerKind=human`/`ownerRef=agent@servicedesk`；客服台 `GET .../thread?all=1` 拿到与转接前
  逐条相同的 4 条历史 + `handoff_assigned` 系统消息；客服在会话内回复落到同一 thread
  （`reply.state=none`、`reason=handoff_assigned`），AI 不再被触发，客户侧看到同一份完整历史与
  人工回复（无需重述）；重复转人工幂等（同 ticketId、不追加消息）；重开 SQLite 文件后工单、
  历史与归属仍在。空会话转人工被 409 `thread_empty` 拒绝。
- A2：两轮对话后无客服在线（`GET .../agents` 为空）→ 客户 `POST .../thread/handoff` 返回 202
  `mode=waiting`、`status=waiting`、`ticketId=sd_*`、`historyCount=4`、state
  `ownerKind=unassigned`/`ownerRef=null`、`handoff.agentRef=null`；会话里是 4 条原样历史 +
  `handoff_waiting` 系统消息（正文明确「没有客服在线」「异步工单」并带 ticketId），没有
  `handoff_assigned` 假通知；收件箱中该会话为 waiting 且 ownerKind=unassigned；等待期间客户追问
  不触发 AI（`reply.reason=handoff_waiting`）且归属仍不假装是人工；在线心跳超过
  `AGENT_ONLINE_WINDOW_MS` 后请求转人工仍走 waiting（不假接手）；客服上线认领等待工单后
  state 与工单均 `assigned` 到该客服、`handoff_claimed` 落地且完整历史仍在；重开 SQLite 文件
  后工单与消息记录仍在。

## 非目标与诚实边界

- 不改转人工主流程语义与界面（`facet/task-threads.js` 仅在 `assigned` 响应补一个顶层
  `ticketId` 字段；`facet/task-thread-routes.js`、`facet/web/src/*` 零改动）。
- 不把故事 `status` 手改成 `verified`——保持 `ready`，由 Tide gate/verdict 按归档证据结算。
- 不涉及线上生产实例；探针用临时 SQLite 夹具与回环 HTTP，真实依赖仅为 Node/express/
  better-sqlite3（随仓库依赖提供）。