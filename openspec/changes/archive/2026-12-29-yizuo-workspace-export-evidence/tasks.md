# Tasks: yizuo-workspace-export-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 核验既有实现（基线 `66aa4e32f1d191f5a7c95e0820b17c7277d39094` 已有）：`server/fleet-template.js` 的 `exportFleetToTemplate` / `parseFleetTemplate` / `checkFleetTemplateDependencies`，`server/fleet-provisioner.js` 的 `importFleetFromTemplate`，`server/routes/fleets.js` 的 `GET /api/fleets/:id/export` 与 `POST /api/fleets/import`，`test/fleet-template-portability.test.mjs` 的 6 条真实路径测试
- [x] 1.2 把 `test/fleet-template-portability.test.mjs` 的 `A1/A2` 合并用例拆为场景前缀命名的 `A1:` / `A2:` 用例（共用 `createTemplateTeamAndExport` 夹具，原有断言全部保留），并新增 `scripts/test-yizuo-stories.mjs` 的 `runFleetExportScenario` 与 `us-yz-workspace-export.A1/.A2` 探针登记
- [x] 1.3 复跑 `node --test test/fleet-template-portability.test.mjs`（7/7 通过）与 A1/A2 探针（均 `pass`），确认验收场景真实成立
- [x] 1.4 新增 `acceptance.yaml`（A1/A2 两条 `command-succeeds` 场景声明）与 `specs/yizuo-workspace-export-evidence/spec.md` 规格增量
- [x] 1.5 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.6 在 `product-blueprints/yizuo.yaml` 为 `us-yz-workspace-export` 登记 `links.changes: [yizuo-workspace-export-evidence]`，version 12→13、updated 置 2026-12-29 并追加 history v13（故事正文、acceptance 与 `status: draft` 保持不变，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-export --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 运行 `node --test test/fleet-template-portability.test.mjs`，7/7 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-workspace-export-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`、`openspec validate yizuo-workspace-export-evidence --strict`、`git diff --check`

## Workflow follow-up

- 归档时把 `specs/yizuo-workspace-export-evidence/spec.md` 合并到
  `openspec/specs/yizuo-workspace-export-evidence/spec.md`；故事 status 保持 draft，
  由 Tide gate/证据链判定 verified。
