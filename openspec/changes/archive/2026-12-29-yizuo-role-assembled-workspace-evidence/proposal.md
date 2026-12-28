---
lane: fix
stories:
  - us-yz-role-assembled-workspace
---

# yizuo 按角色开 workspace 首配证据：us-yz-role-assembled-workspace

## Stories

- `us-yz-role-assembled-workspace` — 按角色开 workspace，首配装好套装、专家与首屏：选一个角色（如「法律」）开 workspace，首配就装好该角色的套装、专家与首屏，不用从空面板开始拼装，第一个回合就在正确的工作面上。

## Why

`product-blueprints/yizuo.yaml` 的 `us-yz-role-assembled-workspace` 的实现已在基线
`66aa4e32f1d191f5a7c95e0820b17c7277d39094` 落地：

- `server/onboarding.js`：`buildPlan` 在配方（`packages/core/src/lib/recipes.ts` 的
  `recipeFor(role)`）之上产出 `defaultExpert` / `layoutPreset` / `landing` 与套装安装清单；
  `roleWorkspaceReadiness` 以纯函数判定「该角色能否按配置开出工作区」——无配方
  （`recipe_missing`）、未配置套装（`no_pack_configured`）、无 marketplace（`marketplace_off`）
  或引用没有任何已发布套装可解析（`no_published_pack`）一律返回 `role_config_missing`；
- `server/routes/onboarding.js`：`POST /api/onboarding/role-workspace` 先做 readiness 判定，
  缺失时返回 422 `role_config_missing` 且在任何副作用之前退出（不写角色、不装包、不切专家、
  不推进阶段）；就绪时一次性安装该角色的套装、选中默认专家（不在目录时如实报告
  `substituted`）、落布局预设与首屏 `landing`，写入角色与 `provisioned` 阶段；
- `test/role-workspace.test.mjs`（7 条：A1 三条、A2 三条 + 1 条纯函数单测，真实 express
  loopback + 真实路由 + 真实 `resolveForUser` 布局解析）与 `scripts/test-yizuo-stories.mjs`
  的 `us-yz-role-assembled-workspace.A1` / `.A2` 场景探针（`node --test
  --test-name-pattern=^A1:` / `^A2:` 真跑上述测试文件）。

但蓝图侧 `us-yz-role-assembled-workspace` 没有挂任何活跃/已归档载体 change，也没有
`acceptance.yaml` 场景声明，实时缺口扫描（`blueprintGapScan` 的 `storyGaps`）因此持续把该故事
列为无载体故事（`no_linked_change`、`evidence_missing: A1, A2`、`scenarioCoverage.declared = 0`）。
本 change 只补故事证据载体、场景声明与蓝图双侧登记，不重复实现业务逻辑、不改故事正文与
`status: ready`（不手改 verified），也不改历史归档。

## What Changes

1. 新增 `openspec/changes/yizuo-role-assembled-workspace-evidence/acceptance.yaml`：
   以 `command-succeeds` 将 `us-yz-role-assembled-workspace.A1` / `.A2` 两条场景绑定到既有
   场景探针 `node scripts/test-yizuo-stories.mjs --story us-yz-role-assembled-workspace
   --scenario A1|A2`（期望 `pass`）。
2. 新增 `specs/yizuo-role-assembled-workspace-evidence/spec.md` 规格增量，锁住 A1/A2 判据：
   以某角色开 workspace 时首配产出套装（pack）、专家与首屏三件且打开即在正确工作面；
   角色没有任何已发布套装时明确报告角色配置缺失（`role_config_missing`）且零副作用，
   不开出半装配的空 workspace；声明与蓝图双侧登记。
3. 新增 `proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml`（本 change 载体）。
4. `product-blueprints/yizuo.yaml`：为 `us-yz-role-assembled-workspace` 登记
   `links.changes: [yizuo-role-assembled-workspace-evidence]`，version 9→10、updated 置
   2026-12-29、追加 history v10 说明；故事正文、acceptance 与 `status: ready` 保持不变。

## 判据口径

- `node scripts/test-yizuo-stories.mjs --story us-yz-role-assembled-workspace --scenario A1`
  → `pass us-yz-role-assembled-workspace.A1`（exit 0）；
- `node scripts/test-yizuo-stories.mjs --story us-yz-role-assembled-workspace --scenario A2`
  → `pass us-yz-role-assembled-workspace.A2`（exit 0）；
- `node --test test/role-workspace.test.mjs` → 7/7 通过；
- `node scripts/check-story-acceptance-decl.mjs yizuo-role-assembled-workspace-evidence`
  → 2 scenario declaration(s) valid；
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`
  → strict 通过（version 10）；
- `openspec validate yizuo-role-assembled-workspace-evidence --strict` → valid。

## 非目标与证据边界

- 不改 `server/onboarding.js`、`server/routes/onboarding.js`、`test/role-workspace.test.mjs`、
  `scripts/test-yizuo-stories.mjs` 既有实现与探针（基线已落地，本包复跑确认通过）。
- 不手改 blueprint 故事 `status` 为 verified；不改历史归档或台账。
- 验证覆盖 A1/A2 两条场景的 HTTP 路由装配与布局解析链路；测试以 fake DB 行与 market/install/
  expert 接缝隔离真实数据库与真实套装市场（仓库既有测试约定），不覆盖浏览器端到端渲染。