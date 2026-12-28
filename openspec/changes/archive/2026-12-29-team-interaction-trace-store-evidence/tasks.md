# Tasks: team-interaction-trace-store-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/test-team-interaction-trace-stories.mjs`：`us-tb-interaction-trace-store` 两条场景的真实锚——A1 真实 `createFleetDatabase` + `recordTurnEvent` 回合结束自动留存（同 session 两轮含工具调用、同 turnId 幂等），经真实 express 路由按 session / 时间范围 / 记录 id 查询回放并逐字段断言 9 个必填字段；A2 真实 HTTP 路由写记录与导出 JSONL（每行一条、id+session 可回溯原会话、session/时间范围过滤、过期记录排除、显式路径与敏感键 `[REDACTED]`、库中原记录不变），匿名 401 / 越权 403 / 无 RBAC 成员 403 均拒并写审计，RBAC 成员与所有者放行亦留审计
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/team-interaction-trace-store-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `us-tb-interaction-trace-store.A1` / `.A2`
- [x] 1.3 在 `product-blueprints/team-builder.yaml` 为 `us-tb-interaction-trace-store` 登记 `links.changes: [team-interaction-trace-store-evidence]` 并追加蓝图 history v5（version 4→5，故事正文与 status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-team-interaction-trace-stories.mjs --story us-tb-interaction-trace-store --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs team-interaction-trace-store-evidence`（2 条场景声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml`、`openspec validate team-interaction-trace-store-evidence --strict`
- [x] 2.3 复跑 `node --test test/team-interaction-trace.test.mjs test/team-interaction-trace-routes.test.mjs`，既有实现测试全绿

## Workflow follow-up

- 归档时把 `specs/team-interaction-trace-store-evidence/spec.md` 合并到 `openspec/specs/team-interaction-trace-store-evidence/spec.md`；故事 status 保持 ready，由 Tide gate/证据链判定 verified，Goal Loop 扫描不再出现该 change 缺口。