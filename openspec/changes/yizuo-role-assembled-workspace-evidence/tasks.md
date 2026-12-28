# Tasks: yizuo-role-assembled-workspace-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 核验既有实现（基线 `66aa4e32f1d191f5a7c95e0820b17c7277d39094` 已有）：`server/onboarding.js` 的 `buildPlan`（套装清单 / `defaultExpert` / `layoutPreset` / `landing`）与 `roleWorkspaceReadiness`（`role_config_missing` 各 reason），`server/routes/onboarding.js` 的 `POST /api/onboarding/role-workspace`（就绪时装套装 + 切专家 + 落首屏，缺失时 422 且零副作用），`test/role-workspace.test.mjs` 的 7 条真实路径测试，`scripts/test-yizuo-stories.mjs` 的 `us-yz-role-assembled-workspace.A1/.A2` 场景探针
- [x] 1.2 复跑 `node --test test/role-workspace.test.mjs`（7/7 通过）与 A1/A2 探针（均 `pass`），确认验收场景真实成立
- [x] 1.3 新增 `acceptance.yaml`（A1/A2 两条 `command-succeeds` 场景声明）与 `specs/yizuo-role-assembled-workspace-evidence/spec.md` 规格增量
- [x] 1.4 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.5 在 `product-blueprints/yizuo.yaml` 为 `us-yz-role-assembled-workspace` 登记 `links.changes: [yizuo-role-assembled-workspace-evidence]`，version 9→10、updated 置 2026-12-29 并追加 history v10（故事正文、acceptance 与 status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-role-assembled-workspace --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 运行 `node --test test/role-workspace.test.mjs`，7/7 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-role-assembled-workspace-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`、`node scripts/check-product-blueprint.mjs changes --strict`、`openspec validate yizuo-role-assembled-workspace-evidence --strict`、`git diff --check`

## Workflow follow-up

- 归档时把 `specs/yizuo-role-assembled-workspace-evidence/spec.md` 合并到
  `openspec/specs/yizuo-role-assembled-workspace-evidence/spec.md`；故事 status 保持 ready，
  由 Tide gate/证据链判定 verified。