# Tasks

## 1. 故事证据载体

- [x] 1.1 核验基线 `1f8035da0d` 已含撤销即时生效与决策审计实现（`lib/rbac-decision.js` 不缓存策略、`facet/rbac-routes.js` 每请求现查 + 软撤销 + `listDecisions` 主体/时间窗过滤 + `ORDER BY at DESC, id DESC` + `requestId`、`test/rbac-runtime.test.mjs` 4 条相关单测、`scripts/test-rbac-live-revocation-audit.mjs` 真 PG+HTTP 探针），本包不重复实现
- [x] 1.2 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-live-revocation-audit` 登记 `links.changes: [agent-rbac-live-revocation-audit-evidence]`（`status` 保持 `ready`，不手改 `verified`），蓝图 version 55 → 56 并追加 history v56
- [x] 1.3 新增 `openspec/changes/agent-rbac-live-revocation-audit-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1/A2 两条场景，判据命令为 `node --test test/rbac-runtime.test.mjs`
- [x] 1.4 新增 `specs/agent-rbac-live-revocation-audit/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-live-revocation-audit/spec.md`
- [x] 1.5 补全 `docs/tide/sprints/sprint-20261229-061321/pkt-040-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node --test test/rbac-runtime.test.mjs` → `tests 12 / pass 12 / fail 0`
- [x] 2.2 `node --test test/rbac-decision.test.mjs` → `tests 11 / pass 11 / fail 0`
- [x] 2.3 真 PostgreSQL 临时 schema + 真 Express loopback 探针 `node scripts/test-rbac-live-revocation-audit.mjs --all` → `PASS us-rbac-live-revocation-audit A1`、`PASS ... A2`，末行 `RBAC_LIVE_REVOCATION_AUDIT pass (2/2)`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-live-revocation-audit-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-live-revocation-audit-evidence --strict` 与 `git diff --check`

## Workflow follow-up

- 归档时确认 `specs/agent-rbac-live-revocation-audit/spec.md` 已与 `openspec/specs/agent-rbac-live-revocation-audit/spec.md` 同步（已同步落盘），故事 verified 状态由 Tide gate/verdict 按场景证据判定。
- 真 PG 探针在有本地 PostgreSQL 的环境复跑（需 `FACET_PG_URI` 或 `TIDE_PG_*` 及 `pg`/`express` 依赖）；无配置时按设计具名报红，不静默跳过。