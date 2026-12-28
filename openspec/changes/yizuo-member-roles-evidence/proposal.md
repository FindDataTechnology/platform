---
lane: fix
stories:
  - us-yz-member-roles
---

# yizuo workspace 成员按角色分权证据：us-yz-member-roles

## Stories

- `us-yz-member-roles` — workspace 成员按角色分权——查看者不能触发运行：作为智能体团队负责人，希望给成员分配查看者/操作者角色，查看者只能看不能跑，以便团队协作有最小权限，不被误操作。

## Why

`product-blueprints/yizuo.yaml` 的 `us-yz-member-roles`（A1/A2）实现已在上一批
（`sprint-20261228-050725` pkt-074，基线 `66aa4e32f1d191f5a7c95e0820b17c7277d39094`）落地：

- `server/routes/fleets-db.js`：`WORKSPACE_MEMBER_ROLES = ["viewer", "operator"]`；
  `fleet_member_roles` 表（`fleet_id + email` 唯一，email 小写归一）与
  `listFleetMemberRoles` / `getFleetMemberRole` / `setFleetMemberRole` / `removeFleetMemberRole`；
  owner 是隐式角色不入表；
- `server/routes/fleets.js`：`WORKSPACE_ROLE_RANK = { viewer: 0, operator: 1 }` 与
  `requireWorkspaceRole(minRole)`（每次请求现读库，不缓存策略）；`requireWorkspaceReader`
  （viewer 可读）/ `requireWorkspaceOperator`（运行触发与编制写面）/ `requireWorkspaceOwner`
  （成员角色管理仅 owner 或 cell admin）；viewer 越权返回 403 +
  `code: "workspace_viewer_read_only"` 且在触碰任何状态之前退出；
  `GET/PUT/DELETE /api/fleets/:id/member-roles[/:email]` 与 `GET /api/fleets/:id` 的
  `memberRoles` / `myRole` 读面；
- `test/workspace-member-roles.test.mjs`（3 条：A1、A2 与角色分配校验，真实 express loopback +
  真实 `createFleetDatabase` 临时 sqlite）与 `scripts/test-yizuo-stories.mjs` 的
  `us-yz-member-roles.A1` / `.A2` 场景探针（`node --test --test-name-pattern=^A1:` / `^A2:`）。

但蓝图侧 `us-yz-member-roles` 的 `status: draft`，没有挂任何活跃/已归档载体 change，也没有
`acceptance.yaml` 场景声明，实时缺口扫描因此持续把该故事判为缺口（`no_linked_change`、
`evidence_missing: A1, A2`、`scenarioCoverage.declared = 0`）。本 change 只补故事证据载体、
场景声明与蓝图双侧登记，不重复实现业务逻辑、不改故事正文与 `status: draft`（不手改
verified），也不改历史归档。

## What Changes

1. 新增 `openspec/changes/yizuo-member-roles-evidence/acceptance.yaml`：以 `command-succeeds`
   将 `us-yz-member-roles.A1` / `.A2` 两条场景绑定到既有场景探针
   `node scripts/test-yizuo-stories.mjs --story us-yz-member-roles --scenario A1|A2`
   （期望 `pass`）。
2. 新增 `specs/yizuo-member-roles-evidence/spec.md` 规格增量，锁住 A1/A2 判据：viewer 触发
   团队运行或改编制一律 403（`workspace_viewer_read_only`）且团队状态无变化、读面仍 200；
   同一 workspace 的 operator 执行同样操作成功，权限差异可复现且角色变更下一次请求即生效；
   以及声明与蓝图双侧登记。
3. 新增 `proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml`（本 change 载体）。
4. `product-blueprints/yizuo.yaml`：为 `us-yz-member-roles` 登记
   `links.changes: [yizuo-member-roles-evidence]`，version 11→12、追加 history v12 说明；
   故事正文、acceptance 与 `status: draft` 保持不变。

## 判据口径

- A1（查看者只读，拒绝且状态无变化）：viewer 调 `POST /api/fleets/:id/start`、改岗名
  （`PATCH /api/fleets/:id/members/:mid`）、加岗（`POST /api/fleets/:id/members`）、改团队配置
  （`PATCH /api/fleets/:id`）、恢复岗（`POST .../members/:mid/resume`）全部 403 且
  `code === "workspace_viewer_read_only"`；owner 读回团队 state 仍 `paused`、名称/岗名/岗数/
  cadence.enabled 均未变；viewer 读详情/成员角色/审计轨迹仍 200（`myRole: "viewer"`）；
  无角色陌生人 403；viewer 不能改角色（403 `workspace_owner_required`）。
- A2（操作者同动作成功、差异可复现）：operator 读详情 `myRole: "operator"`，改岗名 200 且
  生效，触发运行 `POST /start` 200 且 state 变 `active`；同动作换 viewer 依旧 403 且状态不再
  变化；operator 不能自行改角色（403 `workspace_owner_required`）；admin 撤销 operator 角色后
  下一次请求立即 403（策略不缓存）。

## 非目标与证据边界

- 不在本包新增业务实现或前端面板；证据对象是既有真实 express loopback 路由 + 真实 SQLite
  fleet 存储（`test/workspace-member-roles.test.mjs`），不读静态文案、不伪造回执。
- 不手改蓝图故事 `status` 为 verified；不改历史归档或台账。