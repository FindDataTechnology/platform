# Tasks: team-builder-rbac-by-preference-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/test-team-builder-stories.mjs`：`us-tb-rbac-by-preference` 三条场景的真实可复跑探针（真实 `parseFleetTemplate` / `provisionFleetFromTemplate` / 真实 SQLite `fleets-db` / 真实 express fleet 路由 / 统一裁决点 `evaluate` + 决策落库）——A1 四层交集（四层各有一条只被本层收窄的权限不泄漏）+ 越界调用 403 `RBAC_DENIED` 并落含 principal/action/resource/verdict/reason 的决策记录（且与 `evaluateTeamMemberCall` 同判定/`policyId`）；A2 撤销 `update api:packs/publish`（member 不变、不重新登录/换令牌）后下一次调用即时 403 `default-deny`、未撤销权限仍 allow、`GET .../rbac/decisions` 查到 revoke 前后 `allow` → `default-deny` 两条独立相反判定；A3 七类未知权限项经 `parseFleetTemplate` / `compileTeamRbac` / `validateBlueprint` / `provisionFleetFromTemplate` / 真实 HTTP `from-template` 全链路 fail-closed（`team_rbac_unknown_permission`，含「待 agent-rbac 裁决」）且零建队残留、合法声明正例通过
- [x] 1.2 新增 `openspec/changes/team-builder-rbac-by-preference-evidence/acceptance.yaml`，以 `command-succeeds` 声明覆盖 `us-tb-rbac-by-preference.A1` / `.A2` / `.A3`
- [x] 1.3 新增 `specs/team-builder-rbac-by-preference-evidence/spec.md`（Purpose + 4 条 ADDED Requirement），锁住四层交集、撤销即时生效、未知权限项 fail-closed 与双侧登记口径
- [x] 1.4 核对既有实现 `lib/team-rbac.js` / `server/fleet-template.js` / `server/fleet-provisioner.js` / `server/blueprint-validate.js` / `server/routes/fleets.js` / `server/routes/fleets-db.js` 与测试 `test/team-rbac-build.test.mjs` / `test/team-rbac-routes.test.mjs` 已覆盖 A1/A2/A3，无需改运行时代码（不碰 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js`）
- [x] 1.5 在 `product-blueprints/team-builder.yaml` 为 `us-tb-rbac-by-preference` 登记 `links.changes: [team-builder-rbac-by-preference-evidence]`，蓝图 version 9→10 并追加 history v10（故事正文与 `status: ready` 保持不变，不手改 verified）

## 2. 验证

- [x] 2.1 `node scripts/test-team-builder-stories.mjs --story us-tb-rbac-by-preference --scenario A1` → `pass us-tb-rbac-by-preference.A1`
- [x] 2.2 `node scripts/test-team-builder-stories.mjs --story us-tb-rbac-by-preference --scenario A2` → `pass us-tb-rbac-by-preference.A2`
- [x] 2.3 `node scripts/test-team-builder-stories.mjs --story us-tb-rbac-by-preference --scenario A3` → `pass us-tb-rbac-by-preference.A3`
- [x] 2.4 `node --test test/team-rbac-build.test.mjs test/team-rbac-routes.test.mjs` → 4/4 通过
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs team-builder-rbac-by-preference-evidence` → 3 scenario declaration(s) valid
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml` → strict 通过（version 10）；`openspec validate team-builder-rbac-by-preference-evidence --strict` → valid；`node scripts/openspec-ensure-purpose.mjs --root . --change team-builder-rbac-by-preference-evidence` → 已在 delta spec 带 Purpose
- [x] 2.7 `./node_modules/.bin/biome check scripts/test-team-builder-stories.mjs && node --check scripts/test-team-builder-stories.mjs && git diff --check` → 通过 / 无输出

## Workflow follow-up

- 归档时把 `specs/team-builder-rbac-by-preference-evidence/spec.md` 合并进 `openspec/specs/team-builder-rbac-by-preference-evidence/spec.md`；故事 `status: ready` 的晋级由 Tide gate/证据链判定（不手改 verified）。