# Tasks

## 1. 故事证据载体

- [x] 1.1 核验基线 `fc152f4841` 已含统一裁决点与同 schema 决策记录实现（`lib/rbac-decision.js` 的 `evaluate`/`decisionRecord`、`lib/rbac-directory.js` 的 `dirPolicy`/`evaluateDirAccess`、`lib/rbac-toolface.js` 的 `evaluateToolCall`、`lib/rbac-acp-gate.js` 的 `createAcpChatRbac`、`lib/rbac-mcp-adapter.js` 的 `createMcpRbacAdapter`、`lib/rbac-business-api.js` 的 `createFacetAuthzClient`、`facet/rbac-routes.js` 的 `/api/rbac/dir-check` 与 `/api/rbac/toolface` 落同一 `rbac_decisions` 记录面），本包不重复实现
- [x] 1.2 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-single-decision-point` 登记 `links.changes: [agent-rbac-single-decision-point-evidence]`（`status` 保持 `ready`，不手改 `verified`），蓝图 version 58 → 59 并追加 history v59
- [x] 1.3 新增 `openspec/changes/agent-rbac-single-decision-point-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1/A2 两条场景，判据命令为 `node --test test/rbac-single-decision-point.test.mjs`
- [x] 1.4 新增 `specs/agent-rbac-single-decision-point/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-single-decision-point/spec.md`
- [x] 1.5 补全 `docs/tide/sprints/sprint-20261229-070653/pkt-024-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node --test test/rbac-single-decision-point.test.mjs` → `tests 6 / pass 6 / fail 0 / skipped 0`
- [x] 2.2 `node --test test/rbac-single-decision-point.test.mjs test/rbac-decision.test.mjs test/rbac-directory.test.mjs test/rbac-local-directory.test.mjs test/rbac-business-api.test.mjs test/rbac-authorize-identity.test.mjs` → `tests 35 / pass 35 / fail 0 / skipped 0`
- [x] 2.3 真 PostgreSQL 临时 schema（跑完 DROP）+ 真 Express loopback + 真 ACP 子进程真写盘探针 `node scripts/test-rbac-single-decision-point.mjs --all` → `us-rbac-single-decision-point A1 PASS skill=clerk-bot tool=allow dir=allow outsider=default-deny biz=deny rows=4 schema=EQUAL` 与 `us-rbac-single-decision-point A2 PASS role-tool revoked; tool=deny (岗位声明收窄：岗位 clerk 的声明未覆盖 call tool:legal-mcp.search) dir=allow file=written rows=2 schema=EQUAL`（退出码 0）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-single-decision-point-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-single-decision-point-evidence --strict` 与 `git diff --check`

## Workflow follow-up

- 归档时确认 `specs/agent-rbac-single-decision-point/spec.md` 已与 `openspec/specs/agent-rbac-single-decision-point/spec.md` 同步（已同步落盘），故事 verified 状态由 Tide gate/verdict 按场景证据判定。
- 真 PG 探针在有本地 PostgreSQL 的环境复跑（需 `FACET_PG_URI` 或 `TIDE_PG_*` 及 `pg`/`express` 依赖）；无配置时按设计具名 FAIL 非零退出，不静默跳过。