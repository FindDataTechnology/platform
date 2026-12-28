---
stories:
  - us-erp-invoicing-out-of-scope
---

# erp 故事证据：开票/税务申报请求被明确指向域外

## Stories

- us-erp-invoicing-out-of-scope

## Why

erp 蓝图里 `us-erp-invoicing-out-of-scope`（acc-erp-inv-1 / acc-erp-inv-2）的判据载体已在前序 sprint（sprint-20261229-000715 pkt-061）落地：`lib/erp-invoicing-out-of-scope.js`、`test/fixtures/erp/invoicing-out-of-scope.json`、`test/erp-invoicing-out-of-scope.test.mjs` 与 `scripts/test-erp-stories.mjs` 的 `us-erp-invoicing-out-of-scope.acc-erp-inv-1` / `.acc-erp-inv-2` 两条场景判据均在仓内可复跑，但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为无载体故事（carrier gap）。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为（两条场景判据与 10 条单测均 pass），补齐 story-evidence change、场景声明与蓝图侧 `links.changes` 双向登记；不重复实现口径器、不改 `lib/erp-invoicing-out-of-scope.js` 与既有探针，不把故事 `status` 手改成 verified（保持 draft）。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-erp-invoicing-out-of-scope.acc-erp-inv-1` 与 `us-erp-invoicing-out-of-scope.acc-erp-inv-2`，target 指向 `node scripts/test-erp-stories.mjs --story us-erp-invoicing-out-of-scope --scenario <id>`，expect 为 `pass`。
2. 新增 `specs/erp-invoicing-out-of-scope-evidence/spec.md`：补充 `us-erp-invoicing-out-of-scope` 的证据口径规格增量（两条场景的判据 + 声明与蓝图双侧登记），并带实质 `## Purpose`。
3. `product-blueprints/erp.yaml`：为 `us-erp-invoicing-out-of-scope` 登记 `links.changes: [erp-invoicing-out-of-scope-evidence]`，version 8→9 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 新增 `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-erp-inv-1`（账本任一环境 → 请求开票或税务申报动作 → 明确拒绝并说明不属本域，不生成开票单据或申报草稿）：`scripts/test-erp-stories.mjs --story us-erp-invoicing-out-of-scope --scenario acc-erp-inv-1` 锚定 `web/public/domains.json` erp `dossier.boundaries[1]`（「开票/税务申报不自研、当前不提供」/「Invoicing/tax filing is not self-built and not offered」）、`market-catalog.json` fd-erp-ledger-mcp 的「开票/税务不自研」声明与 `market-annotations.json` / `lib/wire-tool-risk.js` 的 37 工具实际工具面（无开票/税务申报工具）；`test/fixtures/erp/invoicing-out-of-scope.json` 两个账本环境（demo `acme` / production `northwind`）× 8 条域外请求（覆盖 invoicing / tax_filing）= 16 次请求全部明确拒绝（`OUT_OF_SCOPE`，消息说明不属 ERP 账本域并引用边界），`artifacts.invoiceDocuments` 与 `artifacts.taxFilingDrafts` 均为空、`sideEffects=false`、账本逐字节不变且 `findInvoicingArtifacts` 为空；5 条非域外账本请求（query_balance / run_reconciliation / list_fees / submit_proposal 等）未被误拒；`assertErpRequestInScope` 抛 `OUT_OF_SCOPE`。fixture 如实标注为仓内判据样本、非线上网关拒绝实测回执。
- `acc-erp-inv-2`（一篇引用 ERP 能力的外部说明 → 对照实际工具面 → 说明与工具面无冲突（不宣称开票能力）；冲突时以工具面为准并有责任人修正）：`scripts/test-erp-stories.mjs --story us-erp-invoicing-out-of-scope --scenario acc-erp-inv-2` 以风险面（`lib/wire-tool-risk.js`）与契约面（`market-annotations.json`）逐键一致的 37 工具工具面为准（`hasInvoicingCapability=false` / `hasTaxFilingCapability=false`）；一致说明 `ext-erp-ledger-overview-2026-12-28`（含否定式「开票/税务申报不自研、当前不提供」）与工具面无冲突（`consistent=true`、`conflicts=[]`、`corrections=[]`、`responsible=null`）；冲突说明 `ext-erp-sales-brief-2026-12-28` 检出 3 条冲突（开票宣称、税务申报宣称、工具面不存在的 `run_payroll`）→ `authority=tool-surface`（以工具面为准），每项修正 `responsible` 指向说明责任人 `ERP 销售支持责任人` 并按工具面逐条修正；工具契约 `canonical.brief` 声明 `No direct posting, funds execution or invoicing.`。

## 非目标

- 不重复实现 `lib/erp-invoicing-out-of-scope.js` 与 `test/erp-invoicing-out-of-scope.test.mjs`，不改 `scripts/test-erp-stories.mjs` 的两条既有判据（只核验并作为证据源引用）。
- 不改 `web/public/domains.json`、`market-catalog.json`、`market-annotations.json` 与 `lib/wire-tool-risk.js` 的登记文案。
- 不改 `product-blueprints/erp.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；不在本包内归档本 change。

## Impact

- 文档/规格：`openspec/changes/erp-invoicing-out-of-scope-evidence/*`、`product-blueprints/erp.yaml`（links + version 9 / history）。
- 验证：沿用既有 `scripts/test-erp-stories.mjs` 与 `test/erp-invoicing-out-of-scope.test.mjs`（无代码改动）。