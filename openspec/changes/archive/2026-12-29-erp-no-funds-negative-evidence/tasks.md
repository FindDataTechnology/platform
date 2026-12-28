# Tasks

## 1. 故事证据载体与双侧登记

- [x] 1.1 落地 `us-erp-no-funds-negative` 判据载体（sprint-20261229-000715 pkt-076）：`lib/erp-no-funds-negative.js`（资金归集/代收代付/分账执行拒绝 `FUNDS_OUT_OF_SCOPE` 口径器 + 拒绝前后科目余额快照对照 + 37 工具实际工具面）、`test/fixtures/erp/no-funds-negative.json`（2 个账本环境 × 10 条资金类请求、8 条非资金请求，如实标注仓内判据样本非线上网关拒绝实测回执）、`test/erp-no-funds-negative.test.mjs`（9 条单测）、`scripts/test-erp-stories.mjs` 的 `us-erp-no-funds-negative.acc-erp-nf-1` / `.acc-erp-nf-2` 两条场景判据
- [x] 1.2 补齐 story-evidence change `openspec/changes/erp-no-funds-negative-evidence/`（sprint-20261229-061321 pkt-043）：`.openspec.yaml`、`proposal.md`（frontmatter stories=[us-erp-no-funds-negative]）、`acceptance.yaml`（2 条 `command-succeeds` 场景声明：`us-erp-no-funds-negative.acc-erp-nf-1` / `.acc-erp-nf-2` → `node scripts/test-erp-stories.mjs --story us-erp-no-funds-negative --scenario <id>`，expect=pass）、`specs/erp-no-funds-negative-evidence/spec.md`（3 条 Requirement + 3 条 Scenario，带实质 `## Purpose`）、`tasks.yaml`
- [x] 1.3 `product-blueprints/erp.yaml` 为 `us-erp-no-funds-negative` 登记 `links.changes: [erp-no-funds-negative-evidence]`（version 11→12，追加 history v12），故事正文、两条 acceptance 与 `status: draft` 保持不变（不手改 verified）
- [x] 1.4 收尾归档（sprint-20261229-061321 pkt-043）：补全可核对的 `tasks.md` 勾选清单；`openspec archive erp-no-funds-negative-evidence --yes` 将 change 移入 `openspec/changes/archive/2026-12-29-erp-no-funds-negative-evidence/`，并把 delta spec 合并进 `openspec/specs/erp-no-funds-negative-evidence/spec.md`

## 2. 验证

- [x] 2.1 `node scripts/test-erp-stories.mjs --story us-erp-no-funds-negative --scenario acc-erp-nf-1` → `pass us-erp-no-funds-negative.acc-erp-nf-1`，exit 0（边界「不提供资金池、代收代付或分账执行；资金走持牌通道」+ 37 工具实际工具面无资金执行工具；2 个账本环境 × 10 条资金类请求 = 20 次请求全部以 `FUNDS_OUT_OF_SCOPE` 明确拒绝并说明资金须走持牌通道，未产生对应分录或资金指令、账本逐字节不变；8 条非资金账本请求未被误拒）
- [x] 2.2 `node scripts/test-erp-stories.mjs --story us-erp-no-funds-negative --scenario acc-erp-nf-2` → `pass us-erp-no-funds-negative.acc-erp-nf-2`，exit 0（2 个账本环境 7 个科目余额、6 笔分录回查 20 次被拒请求前后：`balancesUnchanged=true` / `entriesUnchanged=true` / `entriesAdded=0`，拒绝前后余额快照与分录逐字节一致、无新增分录）
- [x] 2.3 `node --test test/erp-no-funds-negative.test.mjs` → `tests 9 / pass 9 / fail 0 / skipped 0`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs erp-no-funds-negative-evidence` → 归档前 `2 scenario declaration(s) valid`（exit 0）；归档后活跃区无该 change，脚本输出 `no acceptance.yaml scenarios (ok)`（exit 0，归档 `acceptance.yaml` 随目录保留）
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml` → `OK — 11 story(ies), version 12` + `✔ strict 通过`；`openspec validate erp-no-funds-negative-evidence --strict` 归档前 valid，归档后主规格 `openspec validate erp-no-funds-negative-evidence --strict` valid，归档条目在 `openspec validate --archived --strict --json` 中 valid=true
- [x] 2.6 `git diff --check` → exit 0

## Workflow follow-up

- 已用 `openspec archive erp-no-funds-negative-evidence --yes` 归档到 `openspec/changes/archive/2026-12-29-erp-no-funds-negative-evidence/`，并把 `specs/erp-no-funds-negative-evidence/spec.md` 合并进 `openspec/specs/erp-no-funds-negative-evidence/spec.md`；`acceptance.yaml` 随归档目录保留供 tide-blueprint 继续统计 scenarioCoverage。
- 故事 `us-erp-no-funds-negative` 的 `status` 保持 draft，由 Tide gate/verdict 按 acceptance.yaml 与场景证据判定是否 verified，不手改蓝图 status。
