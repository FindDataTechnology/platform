# Tasks

## 1. 故事证据载体与双侧登记

- [x] 1.1 落地 `us-erp-invoicing-out-of-scope` 判据载体（sprint-20261229-000715 pkt-061）：`lib/erp-invoicing-out-of-scope.js`（开票/税务申报域外拒绝 `OUT_OF_SCOPE` 口径器 + 37 工具实际工具面与外部说明对照）、`test/fixtures/erp/invoicing-out-of-scope.json`（2 个账本环境 × 8 条域外请求、5 条非域外请求、一致/冲突外部说明，如实标注仓内判据样本非线上实测回执）、`test/erp-invoicing-out-of-scope.test.mjs`（10 条单测）、`scripts/test-erp-stories.mjs` 的 `us-erp-invoicing-out-of-scope.acc-erp-inv-1` / `.acc-erp-inv-2` 两条场景判据
- [x] 1.2 补齐 story-evidence change `openspec/changes/erp-invoicing-out-of-scope-evidence/`（sprint-20261229-032154 pkt-065）：`.openspec.yaml`、`proposal.md`（frontmatter stories=[us-erp-invoicing-out-of-scope]）、`acceptance.yaml`（2 条 `command-succeeds` 场景声明：`us-erp-invoicing-out-of-scope.acc-erp-inv-1` / `.acc-erp-inv-2` → `node scripts/test-erp-stories.mjs --story us-erp-invoicing-out-of-scope --scenario <id>`，expect=pass）、`specs/erp-invoicing-out-of-scope-evidence/spec.md`（3 条 Requirement + 3 条 Scenario，带实质 `## Purpose`）、`tasks.yaml`
- [x] 1.3 `product-blueprints/erp.yaml` 为 `us-erp-invoicing-out-of-scope` 登记 `links.changes: [erp-invoicing-out-of-scope-evidence]`（version 8→9，追加 history v9），故事正文、两条 acceptance 与 `status: draft` 保持不变（不手改 verified）
- [x] 1.4 收尾归档（sprint-20261229-061321 pkt-015）：补全可核对的 `tasks.md` 勾选清单；`openspec archive erp-invoicing-out-of-scope-evidence --yes` 将 change 移入 `openspec/changes/archive/2026-12-29-erp-invoicing-out-of-scope-evidence/`，并把 delta spec 合并进 `openspec/specs/erp-invoicing-out-of-scope-evidence/spec.md`

## 2. 验证

- [x] 2.1 `node scripts/test-erp-stories.mjs --story us-erp-invoicing-out-of-scope --scenario acc-erp-inv-1` → `pass us-erp-invoicing-out-of-scope.acc-erp-inv-1`，exit 0（2 个账本环境 × 8 条域外请求 = 16 次请求全部 `OUT_OF_SCOPE` 明确拒绝，未生成开票单据/申报草稿、账本逐字节不变；5 条非域外请求未被误拒；37 工具实际工具面无开票/税务申报工具）
- [x] 2.2 `node scripts/test-erp-stories.mjs --story us-erp-invoicing-out-of-scope --scenario acc-erp-inv-2` → `pass us-erp-invoicing-out-of-scope.acc-erp-inv-2`，exit 0（一致说明无冲突；冲突说明检出 3 条冲突，`authority=tool-surface` 以工具面为准并由责任人逐条修正；工具契约 `canonical.brief` 声明 `No direct posting, funds execution or invoicing.`）
- [x] 2.3 `node --test test/erp-invoicing-out-of-scope.test.mjs` → `tests 10 / pass 10 / fail 0 / skipped 0`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs erp-invoicing-out-of-scope-evidence` → 归档前 `2 scenario declaration(s) valid`（exit 0）；归档后活跃区无该 change，脚本输出 `no acceptance.yaml scenarios (ok)`（exit 0，归档 `acceptance.yaml` 随目录保留）
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml` → `OK — 11 story(ies), version 11` + `✔ strict 通过`；`openspec validate erp-invoicing-out-of-scope-evidence --strict` 归档前 valid，归档后主规格 `openspec validate erp-invoicing-out-of-scope-evidence --strict` valid，归档条目在 `openspec validate --archived --strict --json` 中 valid=true
- [x] 2.6 `git diff --check` → exit 0

## Workflow follow-up

- 已用 `openspec archive erp-invoicing-out-of-scope-evidence --yes` 归档到 `openspec/changes/archive/2026-12-29-erp-invoicing-out-of-scope-evidence/`，并把 `specs/erp-invoicing-out-of-scope-evidence/spec.md` 合并进 `openspec/specs/erp-invoicing-out-of-scope-evidence/spec.md`；`acceptance.yaml` 随归档目录保留供 tide-blueprint 继续统计 scenarioCoverage。
- 故事 `us-erp-invoicing-out-of-scope` 的 `status` 保持 draft，由 Tide gate/verdict 按 acceptance.yaml 与场景证据判定是否 verified，不手改蓝图 status。
