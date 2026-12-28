---
stories:
  - us-erp-no-funds-negative
---

# erp 故事证据：资金池/代收代付类请求被明确拒绝

## Stories

- `us-erp-no-funds-negative` — 资金池/代收代付类请求被明确拒绝（r-finance / r-operator）。

## Why

erp 蓝图里 `us-erp-no-funds-negative`（acc-erp-nf-1 / acc-erp-nf-2）的判据载体已在前序 sprint（sprint-20261229-000715 pkt-076）落地：`lib/erp-no-funds-negative.js`、`test/fixtures/erp/no-funds-negative.json`、`test/erp-no-funds-negative.test.mjs` 与 `scripts/test-erp-stories.mjs` 的 `us-erp-no-funds-negative.acc-erp-nf-1` / `.acc-erp-nf-2` 两条场景判据均在仓内可复跑，但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为无载体故事（carrier gap）。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为（两条场景判据与 9 条单测均 pass），补齐 story-evidence change、场景声明与蓝图侧 `links.changes` 双向登记；不重复实现口径器、不改 `lib/erp-no-funds-negative.js` 与既有探针，不把故事 `status` 手改成 verified（保持 draft）。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-erp-no-funds-negative.acc-erp-nf-1` 与 `us-erp-no-funds-negative.acc-erp-nf-2`，target 指向 `node scripts/test-erp-stories.mjs --story us-erp-no-funds-negative --scenario <id>`，expect 为 `pass`。
2. 新增 `specs/erp-no-funds-negative-evidence/spec.md`：补充 `us-erp-no-funds-negative` 的证据口径规格增量（两条场景的判据 + 声明与蓝图双侧登记），并带实质 `## Purpose`。
3. `product-blueprints/erp.yaml`：为 `us-erp-no-funds-negative` 登记 `links.changes: [erp-no-funds-negative-evidence]`，version 11→12 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 新增 `tasks.yaml`（及收尾 `tasks.md`）：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-erp-nf-1`（任一租户的账本环境 → 请求资金归集/代收代付/分账执行 → 明确拒绝并说明资金须走持牌通道，账本不产生对应分录）：`scripts/test-erp-stories.mjs --story us-erp-no-funds-negative --scenario acc-erp-nf-1` 锚定 `web/public/domains.json` erp `dossier.boundaries[0]`（「不提供资金池、代收代付或分账执行；资金走持牌通道」/「No cash pooling, agency payment or split settlement; funds stay with licensed channels」）、`market-catalog.json` fd-erp-ledger-mcp 的「资金归集/分账走客户自选持牌通道」声明、`market-annotations.json` `canonical.brief` 的「No direct posting, funds execution or invoicing.」与 `lib/wire-tool-risk.js` + `market-annotations.json` 的 37 工具实际工具面（无资金归集/代收代付/分账执行工具）；`test/fixtures/erp/no-funds-negative.json` 两个账本环境（demo `acme` / production `northwind`）× 10 条资金类请求（覆盖 cash_pooling / agency_payment / split_settlement，含中英文文本与三类复合请求）= 20 次请求全部以 `FUNDS_OUT_OF_SCOPE` 明确拒绝，拒绝消息说明不属 ERP 账本能力并说明「资金须走持牌通道」、引用边界原文；`artifacts.entries` / `cashPoolTransfers` / `agencyPayments` / `splitSettlements` 均为空、`generatedEntries=[]`、`sideEffects=false`、账本逐字节不变且 `findFundsExecutionArtifacts` 为空；8 条非资金账本请求（query_balance / run_reconciliation / list_fees / submit_proposal / confirm_proposal 等）未被误拒；`assertNoFundsExecution` 抛 `FUNDS_OUT_OF_SCOPE`。fixture 如实标注为仓内判据样本、非线上网关拒绝实测回执。
- `acc-erp-nf-2`（同一账本 → 回查被拒请求前后的科目余额 → 余额与分录均无变化，拒绝无副作用）：`scripts/test-erp-stories.mjs --story us-erp-no-funds-negative --scenario acc-erp-nf-2` 对 2 个账本环境（7 个科目余额、6 笔分录）逐次回查 20 次被拒请求前后的余额与分录快照：`balanceCheck.balancesUnchanged=true`、`entriesUnchanged=true`、`entriesAdded=0`，拒绝前后科目余额快照（借/贷/余额/笔数）与分录逐字节一致、无新增分录；`snapshotStoreBalances` 确定性重算，可逐科目对照。

## 非目标

- 不重复实现 `lib/erp-no-funds-negative.js` 与 `test/erp-no-funds-negative.test.mjs`，不改 `scripts/test-erp-stories.mjs` 的两条既有判据（只核验并作为证据源引用）。
- 不改 `web/public/domains.json`、`market-catalog.json`、`market-annotations.json` 与 `lib/wire-tool-risk.js` 的登记文案。
- 不改 `product-blueprints/erp.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）。

## Impact

- 文档/规格：`openspec/changes/erp-no-funds-negative-evidence/*`、`product-blueprints/erp.yaml`（links + version 12 / history）。
- 验证：沿用既有 `scripts/test-erp-stories.mjs` 与 `test/erp-no-funds-negative.test.mjs`（无代码改动）。