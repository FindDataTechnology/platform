# Tasks: yizuo-fleet-cadence-visible-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 核验既有实现（基线 `4bd46500a9f0b309579db11801b426c21bcf85ba` 已有）：`lib/fleet-cadence-view.js` 的 `buildFleetCadenceView`（下次触发 / 最近回合 / 连续失败标红与失败原因），`server/routes/fleets.js` 的团队列表与总览读面 `cadence` 字段，前端列表卡 / 总览卡 / 管理表渲染与五语言文案，`test/fleet-cadence-view.test.mjs` 的 7 条真实路径测试，`scripts/test-yizuo-stories.mjs` 的 `us-yz-fleet-cadence-visible.A1/.A2` 场景探针
- [x] 1.2 新增 `acceptance.yaml`（A1/A2 两条 `command-succeeds` 场景声明）与 `specs/yizuo-fleet-cadence-visible-evidence/spec.md` 规格增量
- [x] 1.3 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.4 在 `product-blueprints/yizuo.yaml` 为 `us-yz-fleet-cadence-visible` 登记 `links.changes: [yizuo-fleet-cadence-visible-evidence]`，version 8→9、updated 置 2026-12-29 并追加 history v9（故事正文、acceptance 与 status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-cadence-visible --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 运行 `node --test test/fleet-cadence-view.test.mjs`，7/7 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-fleet-cadence-visible-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`、`node scripts/check-product-blueprint.mjs changes --strict`、`openspec validate yizuo-fleet-cadence-visible-evidence --strict`、`git diff --check`

## Workflow follow-up

- 归档时把 `specs/yizuo-fleet-cadence-visible-evidence/spec.md` 合并到
  `openspec/specs/yizuo-fleet-cadence-visible-evidence/spec.md`；故事 status 保持 draft，
  由 Tide gate/证据链判定 verified。