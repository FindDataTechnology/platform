# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-api-projection` 登记 `links.changes: [agent-rbac-api-projection-evidence]`（status 保持 ready），蓝图 version 49 → 50 并追加 history v50
- [x] 1.2 新增 `openspec/changes/agent-rbac-api-projection-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1–A4 四条场景，判据命令为 `node --test test/rbac-projection.test.mjs test/rbac-api-projection-routes.test.mjs`
- [x] 1.3 新增 `specs/agent-rbac-api-projection/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-api-projection/spec.md`
- [x] 1.4 补全 `docs/tide/sprints/sprint-20261228-131411/pkt-007-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 复跑 `node --test test/rbac-projection.test.mjs test/rbac-api-projection-routes.test.mjs` → `tests 11 / pass 11 / fail 0`
- [x] 2.2 复跑真 PostgreSQL 探针 `FACET_PG_URI=postgresql://chengsishi@127.0.0.1:5432/postgres node scripts/test-rbac-api-projection.mjs --all` → A1–A4 全 PASS，末行 `RBAC_API_PROJECTION pass`
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-api-projection-evidence`（4 条场景声明 valid）
- [x] 2.4 通过 `node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-api-projection-evidence --strict` 与 `git diff --check`

## Workflow follow-up

- 归档时同步合并 `specs/agent-rbac-api-projection/spec.md` 到 `openspec/specs/agent-rbac-api-projection/spec.md`（已同步落盘），由 Tide gate/verdict 按场景证据判定故事状态。
- A4 的 `#/rbac` 部分当前由源码锚与既有真浏览器脚本 `scripts/browser-check-rbac-conditions.mjs` 在位校验；若后续需要浏览器级证据，可在带 facet 实例的环境重跑该脚本。