# team-builder-rbac-by-preference-evidence Specification

## Purpose

锁定 team-builder 蓝图故事 `us-tb-rbac-by-preference`（建队时按用户偏好给智能体授予基础设施权限与能力（agent RBAC））三条验收场景的可执行判据与复跑口径：A1 建队实化按四层交集编译每岗权限（只收窄不放宽）且越界调用被同一裁决点拒绝并落决策记录；A2 撤销某岗一份权限（会话与令牌不变）后下一次调用即时被拒，决策记录可查到 revoke 前后两条相反判定；A3 建队校验遇未知权限项 fail-closed 拒绝并指明「待 agent-rbac 裁决」，不默认放行。探针 `scripts/test-team-builder-stories.mjs` 直接驱动真实实现（`lib/team-rbac.js` + `server/fleet-template.js` + `server/fleet-provisioner.js` + `server/blueprint-validate.js` + 真实 SQLite `fleets-db` + 真实 express fleet 路由 + 统一裁决点 `lib/rbac-decision.js`）取证，并由 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 建队实化每岗权限为四层交集只收窄不放宽，越界调用被同一裁决点拒绝并落决策记录

`us-tb-rbac-by-preference` A1 SHALL 以真实建队实化链路（`parseFleetTemplate` → `provisionFleetFromTemplate` → `fleet_members.rbac` → `POST /api/fleets/:id/members/:mid/rbac/authorize`）为验收对象；每岗生效权限 MUST 是用户偏好声明、团队授权、岗位声明与 `pack.allowTools` 四层的交集，任一层收窄 MUST 生效且不得被其他层放宽；越界调用 MUST 由统一裁决点 `lib/rbac-decision.js`（经 `lib/team-rbac.js` 的 `evaluateTeamMemberCall`）拒绝并落含 `principalKind`/`principalId`/`action`/`resource`/`verdict`/`reason` 的决策记录。

#### Scenario: 建队实化按四层交集编译每岗权限，越界调用 403 并落决策记录（A1）

- **WHEN** 运行 `node scripts/test-team-builder-stories.mjs --story us-tb-rbac-by-preference --scenario A1`
- **THEN** 退出 0：真实 `POST /api/fleets/from-template` 建队实化后 `fleet_members.rbac` 生效权限恰为 `update api:packs/publish` 与 `call tool:memory_query`；`create api:packs/publish`（只被团队授权收窄）、`delete api:packs/publish`（只被岗位声明收窄）、`read api:packs/status`（只被用户偏好收窄）、`call tool:secret_tool`（只被 `pack.allowTools` 收窄）均不泄漏；越界 `delete api:packs/publish` 被同一裁决点 403 `RBAC_DENIED` 拒绝，且与直接调用 `evaluateTeamMemberCall` 的判定/`policyId` 一致；落库决策记录含 `principalKind=agent`、`principalId`、`action`、`resource`、`verdict=default-deny`、`reason`

### Requirement: 撤销某岗一份权限后下一次调用即时被拒且决策记录可查 revoke 前后两条相反判定

`us-tb-rbac-by-preference` A2 SHALL 以真实 `DELETE /api/fleets/:id/members/:mid/rbac` 撤销入口与后续 `POST .../rbac/authorize` 调用为验收对象；撤销 MUST 只修改持久化生效权限，MUST NOT 要求重新登录或更换令牌；下一次调用 MUST 立即按现存权限重算并拒绝，未撤销的其他权限 MUST 不受影响；决策记录 MUST 保留 revoke 前后两条相反判定。

#### Scenario: 撤销权限（会话与令牌不变）后下一调用即时 403，决策记录含 allow→default-deny（A2）

- **WHEN** 运行 `node scripts/test-team-builder-stories.mjs --story us-tb-rbac-by-preference --scenario A2`
- **THEN** 退出 0：撤销前同一岗位 `authorize update api:packs/publish` 返回 200 `allow` 并落决策记录；`DELETE .../rbac` 撤销该份权限返回 `removed=1` 且 member id 不变；同一会话/令牌（不重新登录）下下一次调用同一动作/资源立即 403 `RBAC_DENIED`、`verdict=default-deny`；未撤销的 `call tool:memory_query` 仍返回 200 `allow`；`GET .../rbac/decisions` 查到两条独立相反判定（`allow` 与 `default-deny`）均归属同一岗位且同调用通道

### Requirement: 建队校验遇未知权限项 fail-closed 并指明待 agent-rbac 裁决，不默认放行

`us-tb-rbac-by-preference` A3 SHALL 以建队校验入口 `parseFleetTemplate`（及编译层 `compileTeamRbac`、蓝图校验 `validateBlueprint`、`provisionFleetFromTemplate` 与 HTTP `POST /api/fleets/from-template`）为验收对象；未知 action、未知权限字段、未知声明段、非法资源模式、非数组权限声明、非 allow effect 与非法 conditions MUST fail-closed 拒绝，错误 MUST 指明「待 agent-rbac 裁决」；合法权限声明 MUST 正常通过（负例对照），被拒模板 MUST NOT 建队。

#### Scenario: 未知权限项建队校验 fail-closed 且指明「待 agent-rbac 裁决」（A3）

- **WHEN** 运行 `node scripts/test-team-builder-stories.mjs --story us-tb-rbac-by-preference --scenario A3`
- **THEN** 退出 0：七类未知权限项经 `parseFleetTemplate` 校验均返回 `ok=false`、`code=team_rbac_unknown_permission` 且错误文字含「待 agent-rbac 裁决」（不默认放行）；合法声明正例通过并保留 RBAC 声明；绕过模板校验直接调用 `compileTeamRbac` 传未知项同样 fail-closed 且指明「待 agent-rbac 裁决」；`validateBlueprint` 返回 fleet 段同 code 错误并含该口径；`provisionFleetFromTemplate` 与真实 HTTP `POST /api/fleets/from-template` 均被拒且舰队库零残留

### Requirement: 故事场景判据以真实实现的可复跑探针为证据并双侧登记

`scripts/test-team-builder-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/team-rbac.js`、`server/fleet-template.js`、`server/fleet-provisioner.js`、`server/blueprint-validate.js`、`server/routes/fleets-db.js`、`server/routes/fleets.js`、真实 SQLite 团队库与真实回环 HTTP 路由）执行场景判据，任一断言不成立 MUST 具名 fail 非零退出；无参运行 MUST 按 lane-skip 约定退出 0；change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `us-tb-rbac-by-preference` 的 `A1` / `A2` / `A3`，且与蓝图 `links.changes` 双侧登记；故事 `status` 保持 `ready`，不手改 verified。

#### Scenario: 三条场景判据可复跑且声明与双侧登记校验通过

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs team-builder-rbac-by-preference-evidence` 与三条探针命令
- **THEN** 声明校验输出 `team-builder-rbac-by-preference-evidence: 3 scenario declaration(s) valid`，三条探针分别输出 `pass us-tb-rbac-by-preference.A1` / `.A2` / `.A3` 并退出 0；`product-blueprints/team-builder.yaml` 的 `us-tb-rbac-by-preference` 的 `links.changes` 含 `team-builder-rbac-by-preference-evidence` 且 status 仍为 ready