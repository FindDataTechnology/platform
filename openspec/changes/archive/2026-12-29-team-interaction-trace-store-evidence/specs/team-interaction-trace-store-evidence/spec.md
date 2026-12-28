# team-interaction-trace-store-evidence Specification

## Purpose

锁定 team-builder 蓝图故事 `us-tb-interaction-trace-store` 两条验收场景的可执行判据：回合结束自动留存结构化交互轨迹并可经真实 HTTP 路由按 session / 时间范围查询回放（A1）；按过滤条件导出 JSONL（每行一条、带记录 id 可回溯原会话），无权限者导出被拒并记审计，保留期外记录排除且应脱敏字段按规则处理（A2），作为本 change 的声明与执行证据口径。

## ADDED Requirements

### Requirement: 回合结束自动落结构化交互轨迹且可按 session/时间范围查询回放

`server/fleet-events.js` 的 `recordTurnEvent` SHALL 在回合结束时经 `server/team-interaction-trace.js` 自动落一条结构化轨迹记录，schema 固定为 `team-interaction-trace/v1`，`session / member / role / messages / tool_calls / results / verdict / timestamps / source` 9 个字段 MUST 齐全（缺键由 `validateInteractionTraceRecord` 点名报错），同一 `turnId` 重复结算 MUST 幂等不增行；`GET /api/fleets/:id/interaction-traces` MUST 支持按 `session` 与 `from`/`to` 时间范围过滤并按开始时间升序回放，`GET /api/fleets/:id/interaction-traces/:traceId` MUST 可按记录 id 单读。

#### Scenario: 多轮含工具调用交互回合结束落库并回放

- **WHEN** 运行 `node scripts/test-team-interaction-trace-stories.mjs --story us-tb-interaction-trace-store --scenario A1`
- **THEN** 退出 0：同 session 两轮含 `toolBlocks` 的回合经 `recordTurnEvent` 落 2 条记录（同 `turnId` 重放不增行），每条 9 字段齐全且通过 `validateInteractionTraceRecord`（messages 用户/助手内容、tool_calls 的 id/name/args、results 的 callId/result/pending=false、verdict=ok、timestamps 起止 ISO、source=manual、member/role 正确）；HTTP 按 session 回放 2 条且按开始时间升序，按时间范围各命中 1 条，按记录 id 单读一致

### Requirement: 按过滤条件导出 JSONL 且拒权留审计、处理保留期与脱敏

`GET/POST /api/fleets/:id/interaction-traces/export` SHALL 按 session / 时间范围等过滤条件导出 `application/x-ndjson` 的 JSONL（每行一条、含记录 `id` 与 `session` 可回溯原会话，保留期默认 90 天外的记录 MUST 排除）；导出副本 MUST 将记录 `redactFields` 指定路径与敏感键（如 `apiKey`/`password`/`token`）替换为 `[REDACTED]` 且不改动库中原始记录；匿名请求 MUST 401、越权用户 MUST 403（`not_authorized_to_export_interaction_traces`）、未授权 RBAC 的成员 MUST 403（`member_rbac_denied`）且每次拒绝与放行 MUST 写审计（`GET .../export-audit` 可查）；命中 RBAC `read` + `interaction_trace` 的成员与团队所有者 MUST 放行。

#### Scenario: 过滤导出 JSONL、拒权审计与脱敏/保留期处理

- **WHEN** 运行 `node scripts/test-team-interaction-trace-stories.mjs --story us-tb-interaction-trace-store --scenario A2`
- **THEN** 退出 0：按 session 与时间范围导出各 1 行 JSONL 且 `id`/`session` 与原记录一致，全量导出 2 行（120 天前过期记录被排除且默认查询也不可见）；导出中显式 `redactFields` 与 `apiKey` 为 `[REDACTED]`、非敏感字段保留、`maskedFields` 列出脱敏路径、库中原记录保持原值；非 jsonl 格式 400；匿名 401、越权 403、无 RBAC 成员 403 均被拒并留审计行；RBAC 成员与所有者放行并留审计行

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs team-interaction-trace-store-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/team-builder.yaml` 的 `us-tb-interaction-trace-store` 的 `links.changes` 含 `team-interaction-trace-store-evidence`，且 status 仍为 ready（不手改 verified）