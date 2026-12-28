# Tasks: yizuo-member-roles-evidence

## 1. story-evidence 载体与双侧登记

- [x] 1.1 核验既有实现与验收场景对应：`server/routes/fleets.js` 的 `requireWorkspaceRole`（`WORKSPACE_ROLE_RANK = { viewer: 0, operator: 1 }`，viewer 越权 403 + `code: "workspace_viewer_read_only"`，每次请求现读 `fleet_member_roles` 不缓存策略）与 `requireWorkspaceReader` / `requireWorkspaceOperator` / `requireWorkspaceOwner` 门禁；`server/routes/fleets-db.js` 的 `fleet_member_roles` 表与 `listFleetMemberRoles` / `getFleetMemberRole` / `setFleetMemberRole` / `removeFleetMemberRole`
- [x] 1.2 核验既有可执行探针：`test/workspace-member-roles.test.mjs` 的 A1（viewer 触发运行/改编制一律 403 且团队状态无变化、读面仍 200）与 A2（operator 执行同样操作成功、权限差异可复现、角色撤销下一请求立即生效）用例，以及 `scripts/test-yizuo-stories.mjs` 的 `us-yz-member-roles.A1` / `.A2` CHECKS 项（`node --test --test-name-pattern=^A1:` / `^A2:` 真跑）
- [x] 1.3 新增 `acceptance.yaml`（A1/A2 两条 `command-succeeds` 场景声明，绑定 `node scripts/test-yizuo-stories.mjs --story us-yz-member-roles --scenario A1|A2`，expect `pass`）
- [x] 1.4 新增 `specs/yizuo-member-roles-evidence/spec.md` 规格增量（A1/A2 判据口径与声明/蓝图双侧登记）
- [x] 1.5 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.6 在 `product-blueprints/yizuo.yaml` 为 `us-yz-member-roles` 登记 `links.changes: [yizuo-member-roles-evidence]`，version 11→12 并追加 history v12（故事正文、acceptance 与 `status: draft` 保持不变，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node --test test/workspace-member-roles.test.mjs`，3/3 通过（A1 / A2 / 角色分配校验）
- [x] 2.2 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-member-roles --scenario A1` 与 `--scenario A2`，两条均 `pass`（exit 0）
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-member-roles-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`、`openspec validate yizuo-member-roles-evidence --strict`、`git diff --check`

## Workflow follow-up

- 归档时把 `specs/yizuo-member-roles-evidence/spec.md` 合并到
  `openspec/specs/yizuo-member-roles-evidence/spec.md`；故事 status 保持 draft，
  由 Tide gate/证据链判定 verified。