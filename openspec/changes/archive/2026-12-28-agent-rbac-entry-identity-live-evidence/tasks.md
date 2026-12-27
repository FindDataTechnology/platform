# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-entry-identity-live` 登记 `links.changes: [agent-rbac-entry-identity-live-evidence]`（`status: ready` 保持），追加蓝图 history v42
- [x] 1.2 新增 `acceptance.yaml` 覆盖 A1/A2/A3 三条场景；新增 `specs/rbac-entry-identity/spec.md` 并同步 `openspec/specs/rbac-entry-identity/spec.md`
- [x] 1.3 强化 `scripts/rbac-entry-identity-check.mjs` 到 13 项（default-deny authorize、写路由 403 `RBAC_DENIED`、`rbac_decisions` 三类审计 row）并同步 `test/rbac-entry-identity-check.test.mjs`
- [x] 1.4 新增 `test/rbac-entry-identity-live.test.mjs` 锁住 acp-chat / facet-host 角色策略模板裁决口径（A3）

## 2. 验证

- [x] 2.1 复跑 `node --test test/rbac-entry-identity-routes.test.mjs test/rbac-entry-identity-check.test.mjs` → 7/7 pass（含真实进程 13/13）
- [x] 2.2 复跑 `node --test test/rbac-entry-identity-routes.test.mjs` → 6/6 pass
- [x] 2.3 复跑 `node --test test/rbac-policy-seed.test.mjs test/rbac-entry-identity-live.test.mjs` → 2/2 pass
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-entry-identity-live-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-entry-identity-live-evidence --strict` 与 `openspec archive` 归档

## Workflow follow-up

- 归档时确认 `specs/rbac-entry-identity/spec.md` 已合并进 `openspec/specs/rbac-entry-identity/spec.md`，且 goal-loop 扫描不再出现该故事缺口。