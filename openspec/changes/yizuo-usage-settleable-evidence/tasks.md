# Tasks: yizuo-usage-settleable-evidence

## 1. 故事证据载体

- [x] 1.1 `scripts/test-fleet-usage-settlement.mjs`：把既有 A1/A2 场景用例名称改为 `A1:` / `A2:` 前缀（断言与语义不变，周期解析纯函数用例保留原名），使 story 探针可按 `--test-name-pattern=^A1:` / `^A2:` 真跑单场景
- [x] 1.2 扩展 `scripts/test-yizuo-stories.mjs`：新增 `runUsageSettlementScenario` 与 `us-yz-usage-settleable.A1` / `.A2` 两条 CHECKS 判据（真跑 `scripts/test-fleet-usage-settlement.mjs` 的对应场景，要求至少 1 条通过且 0 失败）
- [x] 1.3 新增 `acceptance.yaml`（A1/A2 两条 `command-succeeds` 场景声明）与 `specs/yizuo-usage-settleable-evidence/spec.md` 规格增量，锁住真实 express 路由 + 真实 SQLite + 真实 turn-event 日汇总的判据口径
- [x] 1.4 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.5 在 `product-blueprints/yizuo.yaml` 为 `us-yz-usage-settleable` 登记 `links.changes: [yizuo-usage-settleable-evidence]`，version 14→15、updated 置 2026-12-29 并追加 history v15（故事正文、acceptance 与 status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-usage-settleable --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 运行 `node --test scripts/test-fleet-usage-settlement.mjs`，3/3 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-usage-settleable-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`、`openspec validate yizuo-usage-settleable-evidence --strict`、`git diff --check`

## Workflow follow-up

- 归档时把 `specs/yizuo-usage-settleable-evidence/spec.md` 合并到
  `openspec/specs/yizuo-usage-settleable-evidence/spec.md`；故事 status 保持 draft，
  由 Tide gate/证据链判定 verified，实时缺口扫描不再把该故事列为无载体故事。