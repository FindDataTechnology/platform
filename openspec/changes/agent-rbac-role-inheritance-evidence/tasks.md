# Tasks

## 1. 故事证据载体

- [x] 1.1 核验基线 `fc152f4841` 已含岗位继承「只许收窄」实现（`lib/rbac-roles.js` 的 `rolePrincipalId`/`parseRolePrincipalId`/`teamGrantsFor`/`resourceCovers`/`validateRoleDeclaration`/`roleScopeReport`；`lib/rbac-decision.js` 的 `evaluate()` 岗位 allow 声明构成只收窄允许清单、团队当前授权覆盖兜底（含条件求值）与声明全删回到团队继承；`facet/rbac-routes.js` 的 `POST /api/rbac/policies` 团队归属强制 + 越界 400 逐条点名不落库/裸 id 归一化、`DELETE /api/rbac/policies/:id` 软撤销与 `GET /api/rbac/role-scope`），本包不重复实现
- [x] 1.2 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-role-inheritance` 登记 `links.changes: [agent-rbac-role-inheritance-evidence]`（`status` 保持 `ready`，不手改 `verified`），蓝图 version 59 → 60 并追加 history v60
- [x] 1.3 新增 `openspec/changes/agent-rbac-role-inheritance-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1/A2 两条场景，判据命令为 `node --test test/rbac-role-inheritance.test.mjs`
- [x] 1.4 新增 `specs/agent-rbac-role-inheritance/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-role-inheritance/spec.md`
- [x] 1.5 补全 `docs/tide/sprints/sprint-20261229-070653/pkt-022-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node --test test/rbac-role-inheritance.test.mjs` → `tests 8 / pass 8 / fail 0 / skipped 0`
- [x] 2.2 相关回归 16 文件（`rbac-role-inheritance` / `rbac-decision` / `rbac-directory` / `rbac-conditions` / `rbac-projection` / `rbac-pack-layering` / `rbac-runtime` / `rbac-local-directory` / `rbac-manifest-gate` / `rbac-authorize-identity` / `rbac-api-projection-routes` / `rbac-crud-gen` / `rbac-business-api` / `rbac-business-roles` / `rbac-toolface` / `rbac-single-decision-point`）→ `tests 89 / pass 89 / fail 0 / skipped 0`
- [x] 2.3 真 PostgreSQL 临时 schema（跑完 DROP）+ 真 Express loopback HTTP 探针 `node scripts/test-rbac-role-inheritance.mjs --all` → `PASS us-rbac-role-inheritance A1 — 团队继承允许 → 岗位声明 B/E 收窄（A/D 拒）→ 删除声明恢复（A/D 放行）`、`PASS us-rbac-role-inheritance A2 — 越界条目 400 点名拒收（工具/动作/通配/裸 id）→ 无越界行落库 → 运行期越界声明仍拒`、`RBAC_ROLE_INHERITANCE pass`（退出码 0）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs agent-rbac-role-inheritance-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-role-inheritance-evidence --strict`、`openspec validate agent-rbac-role-inheritance --type spec --strict`、`node scripts/openspec-ensure-purpose.mjs --root . --change agent-rbac-role-inheritance-evidence` 与 `git diff --check`

## Workflow follow-up

- 归档时确认 `specs/agent-rbac-role-inheritance/spec.md` 已与 `openspec/specs/agent-rbac-role-inheritance/spec.md` 同步（已同步落盘），故事 verified 状态由 Tide gate/verdict 按场景证据判定。
- 真 PG 探针在有本地 PostgreSQL 的环境复跑（需 `FACET_PG_URI` 或 `TIDE_PG_*` 及 `express`/`pg` 依赖）；无配置时按设计具名 `BLOCKED(needs-environment)` 非零退出，不静默跳过。