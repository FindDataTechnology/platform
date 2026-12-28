# erp-no-funds-negative-evidence Specification

## Purpose

erp 蓝图 `us-erp-no-funds-negative`（资金池/代收代付类请求被明确拒绝）的验收证据契约：以 `web/public/domains.json` erp `dossier.boundaries[0]`（「不提供资金池、代收代付或分账执行；资金走持牌通道」）、`market-catalog.json` fd-erp-ledger-mcp 的「资金归集/分账走客户自选持牌通道」声明、`market-annotations.json` `canonical.brief` 与 `lib/wire-tool-risk.js` 的 37 工具实际工具面为证据源，经 `scripts/test-erp-stories.mjs` 的 `us-erp-no-funds-negative.acc-erp-nf-1` / `.acc-erp-nf-2` 两条判据复跑：任一租户账本环境的资金归集/代收代付/分账执行请求 MUST 被明确拒绝并说明资金须走持牌通道、账本不产生对应分录；被拒请求前后科目余额与分录 MUST 无变化（拒绝无副作用）；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 任一租户账本环境的资金归集/代收代付/分账执行请求被明确拒绝且不产生对应分录
erp 蓝图的 `us-erp-no-funds-negative` SHALL 以 `lib/erp-no-funds-negative.js` 与 `scripts/test-erp-stories.mjs` 的 `us-erp-no-funds-negative.acc-erp-nf-1` 判据为证据对象；任一租户账本环境的资金归集/代收代付/分账执行请求 MUST 返回 `FUNDS_OUT_OF_SCOPE` 明确拒绝并说明资金须走持牌通道，不产生对应分录或资金指令、账本逐字节不变；非资金类账本请求 MUST NOT 被误拒。

#### Scenario: 任一租户账本环境请求资金归集、代收代付或分账执行被明确拒绝且账本不产生对应分录
- **GIVEN** 两个账本环境（demo `acme` / production `northwind`）与 `test/fixtures/erp/no-funds-negative.json` 的 10 条资金类请求样本（覆盖 cash_pooling / agency_payment / split_settlement）
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-no-funds-negative --scenario acc-erp-nf-1`
- **THEN** 退出 0 并输出 `pass us-erp-no-funds-negative.acc-erp-nf-1`：2 个账本环境 × 10 条资金类请求 = 20 次请求全部以 `FUNDS_OUT_OF_SCOPE` 明确拒绝，拒绝消息说明不属 ERP 账本能力并说明「资金须走持牌通道」、引用边界「不提供资金池、代收代付或分账执行；资金走持牌通道」；`artifacts.entries` / `cashPoolTransfers` / `agencyPayments` / `splitSettlements` 均为空、`generatedEntries=[]`、`sideEffects=false`、账本逐字节不变且 `findFundsExecutionArtifacts` 为空；8 条非资金账本请求未被误拒；`assertNoFundsExecution` 抛 `FUNDS_OUT_OF_SCOPE`；实际工具面 37 个工具不含资金归集/代收代付/分账执行工具

### Requirement: 被拒请求前后科目余额与分录均无变化，拒绝无副作用
erp 蓝图的 `us-erp-no-funds-negative` SHALL 以 `lib/erp-no-funds-negative.js`（`snapshotStoreBalances` / `handleErpFundsRequest`）与 `scripts/test-erp-stories.mjs` 的 `us-erp-no-funds-negative.acc-erp-nf-2` 判据为证据：同一账本回查被拒请求前后的科目余额与分录 MUST 逐字节一致且无新增分录，拒绝 MUST NOT 产生任何账本副作用。

#### Scenario: 同一账本回查被拒请求前后的科目余额与分录无变化
- **GIVEN** 两个账本环境（demo `acme` 4 笔分录 / production `northwind` 2 笔分录，共 7 个科目余额、6 笔分录）与 10 条资金类请求样本
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-no-funds-negative --scenario acc-erp-nf-2`
- **THEN** 退出 0 并输出 `pass us-erp-no-funds-negative.acc-erp-nf-2`：2 个账本环境回查 20 次被拒请求前后——逐次 `balanceCheck.balancesUnchanged=true` / `entriesUnchanged=true` / `entriesAdded=0`，拒绝前后科目余额快照（借/贷/余额/笔数）与分录逐字节一致、无新增分录

### Requirement: us-erp-no-funds-negative 场景声明与蓝图双侧登记
`erp-no-funds-negative-evidence` SHALL 在 `acceptance.yaml` 声明 `us-erp-no-funds-negative` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-erp-no-funds-negative 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-no-funds-negative-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-erp-no-funds-negative.acc-erp-nf-1`、`us-erp-no-funds-negative.acc-erp-nf-2`）valid；`product-blueprints/erp.yaml` 的 `us-erp-no-funds-negative` 的 `links.changes` 含 `erp-no-funds-negative-evidence`，且 `status` 仍为 draft