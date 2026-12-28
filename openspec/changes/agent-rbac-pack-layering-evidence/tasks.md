# Tasks

## 1. 故事证据载体

- [x] 1.1 核验基线 `1f8035da0d` 已含 packs × RBAC 分层实现与判据（`lib/rbac-toolface.js` 的 `normalizeToolPatterns`/`declaredToolFaceInputs`/`effectiveToolFace`/`requiredGroupsGate`/`evaluateToolCall`，`facet/rbac-routes.js` 的 `POST /api/rbac/toolface` 带 `packId`/`agentId` 从已安装 manifest 推导两层并 404/503 不静默放宽，`facet/index.js` 注入 `getInstalledPack`，`test/rbac-pack-layering.test.mjs` 6 条单测，`scripts/test-rbac-pack-layering.mjs` 真 SQLite 装包 + 真 PG + 真 Express 探针），本包不重复实现
- [x] 1.2 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-pack-layering` 登记 `links.changes: [agent-rbac-pack-layering-evidence]`（`status` 保持 `ready`，不手改 `verified`），蓝图 version 56 → 57 并追加 history v57
- [x] 1.3 新增 `openspec/changes/agent-rbac-pack-layering-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1/A2 两条场景，判据命令为 `node --test test/rbac-pack-layering.test.mjs`
- [x] 1.4 新增 `specs/agent-rbac-pack-layering/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-pack-layering/spec.md`
- [x] 1.5 补全 `docs/tide/sprints/sprint-20261229-061321/pkt-056-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node --test test/rbac-pack-layering.test.mjs` → `tests 6 / pass 6 / fail 0 / skipped 0`
- [x] 2.2 `node --test test/rbac-pack-layering.test.mjs test/rbac-conditions.test.mjs test/rbac-runtime.test.mjs test/rbac-api-projection-routes.test.mjs test/rbac-role-inheritance.test.mjs` → `tests 39 / pass 39 / fail 0 / skipped 0`
- [x] 2.3 真 SQLite 装包 + 真 PostgreSQL 临时 schema + 真 Express loopback 探针 `node scripts/test-rbac-pack-layering.mjs --all` → `PASS us-rbac-pack-layering A1`、`PASS us-rbac-pack-layering A2`，末行 `RBAC_PACK_LAYERING pass (2/2)`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-pack-layering-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-pack-layering-evidence --strict` 与 `git diff --check`

## Workflow follow-up

- 归档时确认 `specs/agent-rbac-pack-layering/spec.md` 已与 `openspec/specs/agent-rbac-pack-layering/spec.md` 同步（已同步落盘），故事 verified 状态由 Tide gate/verdict 按场景证据判定。
- 真 PG 探针在有本地 PostgreSQL 的环境复跑（需 `FACET_PG_URI` 或 `TIDE_PG_*` 及 `pg`/`express` 依赖）；无配置时按设计具名报红，不静默跳过。