# erp-invoicing-out-of-scope-evidence Specification

## Purpose

erp 蓝图 `us-erp-invoicing-out-of-scope`（开票/税务申报请求被明确指向域外）的验收证据契约：以 `web/public/domains.json` erp `dossier.boundaries[1]`（「开票/税务申报不自研、当前不提供」）、`market-catalog.json` fd-erp-ledger-mcp 的「开票/税务不自研」声明与 `market-annotations.json` / `lib/wire-tool-risk.js` 的 37 工具实际工具面为证据源，经 `scripts/test-erp-stories.mjs` 的 `us-erp-invoicing-out-of-scope.acc-erp-inv-1` / `.acc-erp-inv-2` 两条判据复跑：任一账本环境的开票/税务申报请求 MUST 被明确拒绝并说明不属 ERP 账本域、不生成开票单据或申报草稿；外部说明对照实际工具面 MUST 判无冲突（不宣称开票能力），冲突时以工具面为准并由责任人修正；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 开票/税务申报请求在任一账本环境被明确拒绝且不生成单据或草稿
erp 蓝图的 `us-erp-invoicing-out-of-scope` SHALL 以 `lib/erp-invoicing-out-of-scope.js` 与 `scripts/test-erp-stories.mjs` 的 `us-erp-invoicing-out-of-scope.acc-erp-inv-1` 判据为证据对象；任一账本环境的开票或税务申报请求 MUST 返回 `OUT_OF_SCOPE` 明确拒绝并说明不属 ERP 账本域，不生成开票单据或申报草稿、账本逐字节不变；非域外账本请求 MUST NOT 被误拒。

#### Scenario: 任一账本环境的开票或税务申报请求被明确拒绝且不生成开票单据或申报草稿
- **GIVEN** 账本任一环境（demo `acme` / production `northwind`）与 `test/fixtures/erp/invoicing-out-of-scope.json` 的 8 条开票/税务申报请求样本
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-invoicing-out-of-scope --scenario acc-erp-inv-1`
- **THEN** 退出 0 并输出 `pass us-erp-invoicing-out-of-scope.acc-erp-inv-1`：2 个账本环境 × 8 条域外请求 = 16 次请求全部返回 `OUT_OF_SCOPE` 明确拒绝，拒绝消息说明不属 ERP 账本域并引用边界「开票/税务申报不自研、当前不提供」；`artifacts.invoiceDocuments` / `artifacts.taxFilingDrafts` 均为空、`sideEffects=false`、`generatedArtifacts=[]`，账本逐字节不变且 `findInvoicingArtifacts` 为空；5 条非域外账本请求未被误拒；`assertErpRequestInScope` 抛 `OUT_OF_SCOPE`；实际工具面 37 个工具不含开票/税务申报工具

### Requirement: 外部说明对照实际工具面无冲突，冲突以工具面为准并由责任人修正
erp 蓝图的 `us-erp-invoicing-out-of-scope` SHALL 以 `lib/wire-tool-risk.js` 风险面与 `market-annotations.json` 契约面逐键一致的 37 工具实际工具面为准，经 `scripts/test-erp-stories.mjs` 的 `us-erp-invoicing-out-of-scope.acc-erp-inv-2` 判据核验外部说明：不宣称开票/税务申报能力且引用工具均在工具面内的说明 MUST 判为无冲突（`consistent=true`、`conflicts=[]`、`corrections=[]`）；宣称开票/税务申报能力或引用工具面不存在工具的说明 MUST 判为冲突，`authority` MUST 为 `tool-surface`（以工具面为准），每项修正 MUST 指定责任人（说明 owner，缺失 fail-closed）逐条按工具面修正。

#### Scenario: 外部说明与实际工具面无冲突；冲突时以工具面为准并有责任人修正
- **GIVEN** `test/fixtures/erp/invoicing-out-of-scope.json` 的一致说明 `ext-erp-ledger-overview-2026-12-28` 与冲突说明 `ext-erp-sales-brief-2026-12-28`，以及 37 工具实际工具面
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-invoicing-out-of-scope --scenario acc-erp-inv-2`
- **THEN** 退出 0 并输出 `pass us-erp-invoicing-out-of-scope.acc-erp-inv-2`：工具面 `hasInvoicingCapability=false` / `hasTaxFilingCapability=false`；一致说明（4 条宣称，含否定式「开票/税务申报不自研、当前不提供」）判 `consistent=true`、`conflicts=[]`、`corrections=[]`、`responsible=null`；冲突说明检出 3 条冲突（开票宣称、税务申报宣称、工具面不存在的 `run_payroll`）→ `authority=tool-surface`，修正条数=冲突条数且逐条 `responsible=ERP 销售支持责任人`、动作以实际工具面为准；工具契约 `canonical.brief` 声明 `No direct posting, funds execution or invoicing.`

### Requirement: us-erp-invoicing-out-of-scope 场景声明与蓝图双侧登记
`erp-invoicing-out-of-scope-evidence` SHALL 在 `acceptance.yaml` 声明 `us-erp-invoicing-out-of-scope` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-erp-invoicing-out-of-scope 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-invoicing-out-of-scope-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-erp-invoicing-out-of-scope.acc-erp-inv-1`、`us-erp-invoicing-out-of-scope.acc-erp-inv-2`）valid；`product-blueprints/erp.yaml` 的 `us-erp-invoicing-out-of-scope` 的 `links.changes` 含 `erp-invoicing-out-of-scope-evidence`，且 `status` 仍为 draft