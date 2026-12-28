# yizuo-member-roles-evidence Specification

## Purpose

锁定 yizuo 蓝图 `us-yz-member-roles`（workspace 成员按角色分权——查看者不能触发运行）两条
验收场景的证据口径：同一 workspace 里查看者（viewer）触发团队运行或改编制被明确拒绝（403）
且团队状态无变化、读面仍可读（A1）；同一 workspace 的操作者（operator）执行同样操作成功，
权限差异可复现（A2）。证据以真实 express loopback 路由 + 真实 SQLite fleet 存储的
`test/workspace-member-roles.test.mjs` 与 `scripts/test-yizuo-stories.mjs` 的 A1/A2 场景探针
为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: us-yz-member-roles 的验收以真实角色门禁路由与真实成员角色表为证据源

yizuo 蓝图的 `us-yz-member-roles` SHALL 以 `server/routes/fleets.js` 的工作区角色门禁
（`requireWorkspaceReader` / `requireWorkspaceOperator` / `requireWorkspaceOwner`）与
`server/routes/fleets-db.js` 的 `fleet_member_roles` 表（真实 express loopback 路由 + 真实
SQLite 存储）为证据对象；判据 MUST 是可执行断言：查看者写操作未返回 403 或被拒绝后团队状态
发生变化、操作者执行同样操作未成功、或角色撤销未在下一请求生效时，MUST 具名报红。

#### Scenario: 查看者被 403 拒绝且团队状态无变化，读面仍可读

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-member-roles --scenario A1`
- **THEN** 退出 0：`test/workspace-member-roles.test.mjs` 的 `A1:` 用例通过——owner 经真实
  `PUT /api/fleets/:id/member-roles/:email` 分配后，viewer 调
  `POST /api/fleets/fleet-roles/start`、`PATCH /api/fleets/fleet-roles/members/member-1`、
  `POST /api/fleets/fleet-roles/members`、`PATCH /api/fleets/fleet-roles`、
  `POST /api/fleets/fleet-roles/members/member-1/resume` 一律 403 且
  `code === "workspace_viewer_read_only"`；owner 读回 `fleet.state === "paused"`、团队名仍
  `Roles Team`、岗数仍 1、岗名仍 `Researcher`、`cadence.enabled === false`；viewer 读详情
  （`myRole: "viewer"`、`memberRoles.length === 2`）/`member-roles`（viewerCount 1、
  operatorCount 1）/`audit-trail` 均 200；无角色陌生人 403；viewer 不能分配角色（403
  `workspace_owner_required`）。

#### Scenario: 操作者执行同样操作成功，权限差异可复现

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-member-roles --scenario A2`
- **THEN** 退出 0：`test/workspace-member-roles.test.mjs` 的 `A2:` 用例通过——operator 读
  详情 `myRole === "operator"`；`PATCH /api/fleets/fleet-roles/members/member-1` 返回 200 且
  岗名生效；`POST /api/fleets/fleet-roles/start` 返回 200 且 `fleet.state === "active"`；
  同一动作换 viewer 依旧 403 且状态不再变化（岗名保持 `Researcher (operator edit)`、state
  保持 `active`）；operator 不能改角色（403 `workspace_owner_required`）；admin
  `DELETE /api/fleets/fleet-roles/member-roles/operator@test` 后 operator 下一次
  `PATCH` 立即 403（角色每次请求现读、不缓存）。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-member-roles-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的 `us-yz-member-roles`
  的 `links.changes` 含 `yizuo-member-roles-evidence`，且 status 仍为 draft（不手改 verified）。