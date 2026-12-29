---
lane: fix
stories:
  - us-tb-rbac-by-preference
---

# Change: team-builder-rbac-by-preference-evidence

## Why

team-builder 蓝图的 `us-tb-rbac-by-preference`（建队时按用户偏好给智能体授予基础设施权限与能力（agent RBAC））仍是 `status: ready`，且没有挂任何活跃载体 change——蓝图无法把它判成 verified，实时缺口扫描持续把它列为 story gap。

实现面已在 main 落地（commit `bcdb7d5342`，2026-12-25 特殊处置 fix 车道；统一权限内核 `af42100ba6` 之后仍兼容）：

- `lib/team-rbac.js`：四层交集编译（用户偏好声明 ∩ 团队授权 ∩ 岗位声明 ∩ `pack.allowTools`）、未知权限项 fail-closed（错误带「待 agent-rbac 裁决」）、撤销与运行期裁决（复用 `lib/rbac-decision.js` 唯一裁决点 `evaluate()` / `decisionRecord()`）；
- `server/fleet-template.js` / `server/fleet-provisioner.js`：模板校验接受并校验 `fleet.rbac` 与 `member.rbac`，建队实化把编译后的每岗生效权限写入 `fleet_members.rbac`；
- `server/routes/fleets-db.js` / `server/routes/fleets.js`：`fleet_rbac_decisions` 表与 `appendRbacDecision` / `listRbacDecisions`，岗位权限读面、`POST .../rbac/authorize` 裁决入口、`DELETE .../rbac` 撤销入口、`GET .../rbac/decisions` 决策记录读面；
- 既有测试 `test/team-rbac-build.test.mjs` / `test/team-rbac-routes.test.mjs` 覆盖四层交集、未知项拒收、撤销即时拒与决策记录。

缺的是把三条场景写成可独立复跑的故事场景判据、登记 `acceptance.yaml`，并在蓝图故事侧补 `links.changes` 双侧登记。本次基于当前 main/集成分支（蓝图已是 pkt-004 之后的 version 9）重做收口：不碰 `lib/rbac-host-routes.js`、`rbac/services/facet-host.json`、`server.js`（避免与最新 main 的 wire table / 路由改动冲突），只补证据载体，不改已验证的实现语义，不改故事正文与 `status: ready`（verified 由 Tide 证据链判定）。

## Stories

- `us-tb-rbac-by-preference` — 建队时按用户偏好给智能体授予基础设施权限与能力（agent RBAC）。

## What Changes

1. 新增 `scripts/test-team-builder-stories.mjs`（参数化探针，`--story us-tb-rbac-by-preference --scenario A1|A2|A3 | --all`，无参按 lane-skip 打印 usage 并退出 0）：
   - **A1**：真实 `POST /api/fleets/from-template` 建队实化 → 断言 `fleet_members.rbac` 的生效权限是四层交集（`update api:packs/publish`、`call tool:memory_query` 保留；`create api:packs/publish` 只被团队授权收窄、`delete api:packs/publish` 只被岗位声明收窄、`read api:packs/status` 只被用户偏好收窄、`call tool:secret_tool` 只被 `pack.allowTools` 收窄）；范围外 `delete api:packs/publish` 被同一裁决点 403 `RBAC_DENIED` 拒绝，并与直接调用 `evaluateTeamMemberCall` 的判定/`policyId` 对齐（同裁决点）；决策记录落库且含 `principalKind`/`principalId`/`action`/`resource`/`verdict`/`reason`；
   - **A2**：同一岗位先 `authorize update api:packs/publish` → allow 并落记录；`DELETE .../rbac` 只撤销该份权限（member id 不变、同一会话/令牌不重新登录）；下一次调用无需重新登录即 403 `default-deny`，且未撤销的 `call tool:memory_query` 仍放行（只撤一份不误伤）；`GET .../rbac/decisions` 查到 revoke 前后两条独立且相反的判定（`allow` → `default-deny`），归属同一岗位、同通道；
   - **A3**：真实 `parseFleetTemplate` 校验含 RBAC 声明的团队规格：未知 action / 未知权限字段 / 未知声明段 / 非法资源模式 / 非数组权限声明 / 非 allow effect / 非法 conditions 七类均 fail-closed（`code=team_rbac_unknown_permission`，错误文字含「待 agent-rbac 裁决」，不默认放行）；合法声明正例通过并保留 RBAC 声明；`compileTeamRbac` 直接传未知项同样 fail-closed；`validateBlueprint` 返回 fleet 段同 code 错误并指明口径；`provisionFleetFromTemplate` 与真实 HTTP `POST /api/fleets/from-template` 均被拒且零建队残留。
2. 新增 `openspec/changes/team-builder-rbac-by-preference-evidence/acceptance.yaml`：A1/A2/A3 三条 dotted 场景声明（`command-succeeds`，分别绑定探针命令）。
3. 新增 `openspec/changes/team-builder-rbac-by-preference-evidence/specs/team-builder-rbac-by-preference-evidence/spec.md` 规格增量（Purpose + 4 条 ADDED Requirement），锁住四层交集、撤销即时生效、未知权限项 fail-closed 与双侧登记口径。
4. `product-blueprints/team-builder.yaml`：为 `us-tb-rbac-by-preference` 登记 `links.changes: [team-builder-rbac-by-preference-evidence]`，蓝图版本 9→10 并追加 history v10（保留 v9 及更早历史）；故事正文、验收场景与 `status: ready` 不变（不手改 verified）。

## 判据口径

- `A1`：`node scripts/test-team-builder-stories.mjs --story us-tb-rbac-by-preference --scenario A1` → `pass us-tb-rbac-by-preference.A1`（exit 0）：生效权限恰为 `update api:packs/publish` + `call tool:memory_query`，四层各有一条只被本层收窄的权限不泄漏；越界调用 403 `RBAC_DENIED` 并落含 principal/action/resource/verdict/reason 的决策记录，且与直接 `evaluateTeamMemberCall` 同判定。
- `A2`：`node scripts/test-team-builder-stories.mjs --story us-tb-rbac-by-preference --scenario A2` → `pass us-tb-rbac-by-preference.A2`（exit 0）：撤销只改持久化权限（member 不变、不重新登录），下一调用 403 `default-deny`，未撤销权限仍 allow；决策记录可查 revoke 前后 `allow` 与 `default-deny` 两条相反判定（两条独立记录、同一岗位/通道）。
- `A3`：`node scripts/test-team-builder-stories.mjs --story us-tb-rbac-by-preference --scenario A3` → `pass us-tb-rbac-by-preference.A3`（exit 0）：七类未知权限项在 parse / 编译 / 蓝图校验 / 建队校验 / HTTP from-template 全链路 fail-closed（`team_rbac_unknown_permission` + 「待 agent-rbac 裁决」），零建队残留；合法声明正例通过。
- `node --test test/team-rbac-build.test.mjs test/team-rbac-routes.test.mjs` → 既有 4 条测试全绿。
- `node scripts/check-story-acceptance-decl.mjs team-builder-rbac-by-preference-evidence` → 3 scenario declaration(s) valid。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml` → strict 通过（version 10）。
- `openspec validate team-builder-rbac-by-preference-evidence --strict` → valid。

## Non-goals

- 不重写 `lib/team-rbac.js` / `server/fleet-template.js` / `server/fleet-provisioner.js` / `server/routes/fleets*.js` 的既有实现语义；
- 不改 `lib/rbac-host-routes.js`、`rbac/services/facet-host.json`、`server.js` 等与最新 main 可能冲突的生成/路由文件；
- 不改 `product-blueprints/team-builder.yaml` 的故事正文、验收场景与 `status: ready`（不手改 verified）；
- 不改历史归档 change，不新增生产发布动作；不覆盖线上真实 PG / 生产集群（探针以真实本地 SQLite 团队库 + 真实 express 回环路由验证）。

## Impact

- 文档/规格：`openspec/changes/team-builder-rbac-by-preference-evidence/*`、`product-blueprints/team-builder.yaml`、`docs/tide/sprints/sprint-20261229-092128/pkt-022-change-summary/instance.json`。
- 测试：新增可复跑探针 `scripts/test-team-builder-stories.mjs`（`us-tb-rbac-by-preference.A1|A2|A3`），复用既有单测 `test/team-rbac-build.test.mjs`、`test/team-rbac-routes.test.mjs`。