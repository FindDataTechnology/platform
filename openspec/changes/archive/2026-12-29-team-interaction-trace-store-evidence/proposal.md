---
lane: fix
stories:
  - us-tb-interaction-trace-store
---

# Change: team-interaction-trace-store-evidence

## Why

`us-tb-interaction-trace-store`（关键对话与智能体交互结构化留存，可按会话/时间查询并按权限导出供系统迭代与模型微调）在仓内已有完整实现与测试：

- `lib/team-interaction-trace.js`：`buildInteractionTraceRecord` / `validateInteractionTraceRecord` / `interactionTraceFromTurn` 固定 schema `session / member / role / messages / tool_calls / results / verdict / timestamps / source`（缺键点名报错，不静默省略）；`parseInteractionTraceFilters` / `filterInteractionTraces` 支持 session / 时间范围 / member / verdict / source 过滤；`maskInteractionTraceForExport` 按显式 `redactFields` 与敏感键名/`sensitive:true` 替换为 `[REDACTED]`（不改原记录）；`isInteractionTraceExpired` / `interactionTraceRetentionCutoff` 按默认 90 天保留期（`INTERACTION_TRACE_RETENTION_DAYS` 可配）排除过期记录；`serializeInteractionTraceJsonl` 每行一条；`authorizeInteractionTraceExport` 复用 `lib/team-rbac.js` 唯一裁决点（所有者放行 / 成员须命中 RBAC `read` + `interaction_trace`）。
- `server/team-interaction-trace.js` + `server/fleet-events.js`：回合结束（`recordTurnEvent`）自动落轨迹（同 turnId 幂等），以及显式 POST 录入入口。
- `server/routes/fleets-db.js`：`fleet_interaction_traces` / `fleet_interaction_trace_exports` 表与 append/get/list/audit 方法。
- `server/routes/fleets.js`：`GET/POST /api/fleets/:id/interaction-traces`、`GET/POST .../export`、`GET .../export-audit`、`GET .../:traceId`（导出拒绝与放行都写审计）。
- `test/team-interaction-trace.test.mjs`（6 用例）与 `test/team-interaction-trace-routes.test.mjs`（1 条路由 E2E）均绿。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml` 场景声明，Tide 的实时缺口扫描持续把该故事判成 story gap，场景证据链无法闭合。本 change 只补故事证据载体与可复跑场景探针，不改既有实现行为、不改故事正文与 `status: ready`（不手改 verified）。

## Stories

- `us-tb-interaction-trace-store` — 关键对话与智能体交互结构化留存，可导出供系统迭代与模型微调（r-data / r-owner，yizuo-platform）。

## What Changes

1. 新增 `scripts/test-team-interaction-trace-stories.mjs`：两条场景的真实可执行判据（独立探针，带 lane-skip 标记）：
   - `A1`：真实 `createFleetDatabase`（sqlite 落盘测试夹具）+ `recordTurnEvent` 连跑同 session 两轮含工具调用的回合（同 turnId 重放幂等），经真实 express 路由 `GET /api/fleets/:id/interaction-traces` 按 session 回放 2 条且按开始时间升序、按时间范围各取 1 条、按记录 id 单读一致；逐字段断言 9 个必填字段、schema、消息角色与内容、tool_calls / results（callId、result、pending=false）、verdict、timestamps、source。
   - `A2`：真实路由 `POST /interaction-traces` 写入带 `redactFields` 与敏感键的会话记录，再经 `GET/POST .../export` 按 session 与时间范围导出：JSONL 每行一条、带记录 id 与 session 且可回溯原会话；保留期外（120 天前）记录被默认查询与导出排除；导出副本中显式路径与 `apiKey` 被替换为 `[REDACTED]`、非敏感字段保留且库中原始记录不变；匿名 401 / 越权 403 / 无 RBAC 成员 403 均拒并写审计（export-audit 可查），RBAC 成员与所有者放行亦留审计。
2. 新增 `openspec/changes/team-interaction-trace-store-evidence/acceptance.yaml`：以 `command-succeeds` 声明覆盖 `us-tb-interaction-trace-store.A1` / `.A2`。
3. 新增 `specs/team-interaction-trace-store-evidence/spec.md` 规格增量。
4. `product-blueprints/team-builder.yaml`：为 `us-tb-interaction-trace-store` 登记 `links.changes: [team-interaction-trace-store-evidence]`，蓝图 `version: 4 → 5`、`updated: 2026-12-29` 并追加 history v5；故事 `status` 保持 `ready`。

## 判据口径

- `A1`：回合结束自动落库的结构化记录 9 字段齐全且通过 `validateInteractionTraceRecord`；同 turnId 重复结算不增行；`GET .../interaction-traces?session=` 回放 2 条按开始时间升序；`GET .../interaction-traces?from=&to=` 命中对应单条；`GET .../interaction-traces/:traceId` 单读一致。
- `A2`：导出响应 `content-type: application/x-ndjson`、`x-trace-retention-days: 90`；按 session / 时间范围过滤生效；每行含 id 与 session 并可 `getInteractionTrace(id)` 回溯原会话；过期记录不出现在导出与默认查询；显式 `redactFields` 与敏感键被替换为 `[REDACTED]` 且 `maskedFields` 列出路径；匿名 401、越权用户 403（`not_authorized_to_export_interaction_traces`）、无 RBAC 成员 403（`member_rbac_denied`）均留审计行；RBAC 成员与所有者放行亦留审计行。

## Non-goals

- 不改 `lib/team-interaction-trace.js`、`server/team-interaction-trace.js`、`server/routes/fleets*.js` 的既有行为与 schema；
- 不改 `product-blueprints/team-builder.yaml` 的故事正文 / acceptance 文本 / `status: ready`；
- 不改历史归档 change，不把故事手改成 verified（由 Tide gate/证据链判定）。

## Impact

- 文档：`product-blueprints/team-builder.yaml`（links.changes + version 5 + history v5）、`openspec/changes/team-interaction-trace-store-evidence/*`。
- 测试探针：`scripts/test-team-interaction-trace-stories.mjs`（独立探针；无参被单元分片收集时按 lane-skip 约定退出 0）。
- 既有测试回归：`test/team-interaction-trace.test.mjs`、`test/team-interaction-trace-routes.test.mjs`。