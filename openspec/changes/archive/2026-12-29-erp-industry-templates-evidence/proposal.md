# erp 故事证据：换行业用模板，不重做科目与规则（新租户模板初始化）

## Stories

- `us-erp-industry-templates` — 换行业用模板，不重做科目与规则（r-operator）。

## Why

erp 蓝图 `us-erp-industry-templates`（acc-erp-5）要求「新租户选一个行业模板（跨境/餐饮/仓配），科目表与过账规则直接可用」，且验收明确「仓内无带日期的新租户模板初始化回执，拿到前本场景不可判过」。本 change 补齐该故事的最小可交付闭环与可复跑证据：

- 新增 `lib/erp-industry-templates.js`：复用 `lib/erp-template-switch.js` 的 `initializeTenantFromTemplate`（三套模板展开为新租户科目表/科目映射/过账规则，回执带日期），新增 `postFirstEntry(store, tenantId, event)` —— 新租户首笔过账按模板规则落科目，核对借贷科目/映射/平衡后 append-only 追加进 `tenant.entries`，之后可用 `queryTenantBalances` 按分录重算余额；失败一律 fail-closed 且账本不变。
- 新增 `test/fixtures/erp/industry-template-init.json` 与 `test/erp-industry-templates.test.mjs`：三套模板各自初始化一个新租户（`newco_crossborder` / `newco_restaurant` / `newco_warehousing`，2026-12-29）并完成首笔 `order.placed` 88.88 CNY 过账的判据样本与预期。
- 新增 `scripts/capture-erp-industry-template-receipt.mjs` 并冻结 2026-12-29 本地真跑带日期回执 `openspec/changes/erp-industry-templates-evidence/receipts/new-tenant-template-init-2026-12-29.json`：真实 `fd-erp-vertical-templates@20edf96` 三套 account-mapping pack（`load_mapping_pack` / `apply_mapping`）+ 真实 `fd-erp-ledger-mcp@34e8e40` 内核（`create_schema`/`migrate` → `seed_universal_accounts` → `submit_proposal` → `confirm_proposal` → `query_balance`/`query_entries`）连真实 PostgreSQL 临时库（采集后 DROP），如实标注 `provenance.kind=local-real-run`，非生产线上调用回执。
- 在 `scripts/test-erp-stories.mjs` 增加 `us-erp-industry-templates.acc-erp-5` 场景判据，在 `acceptance.yaml` 声明该 dotted 场景，并在蓝图 `links.changes` 双侧登记；故事 `status` 保持 `draft`。

## What Changes

1. 新增 `lib/erp-industry-templates.js`：`postFirstEntry`（新租户首笔过账按模板规则落科目、平衡校验、append-only 追加、重复分录 fail-closed）并复用 `initializeTenantFromTemplate` / `buildTemplateChart` / `UNIVERSAL_ACCOUNTS`。
2. 新增 `test/fixtures/erp/industry-template-init.json`：三套模板新租户样本、首笔事件与预期科目/余额/回执字段。
3. 新增 `test/erp-industry-templates.test.mjs`：覆盖 acc-erp-5 主场景、首笔过账与余额重算、2026-12-29 本地真跑回执与模板/fixture 同源对账、初始化与首笔过账 fail-closed 负例。
4. 新增 `scripts/capture-erp-industry-template-receipt.mjs` 与 `receipts/new-tenant-template-init-2026-12-29.json`：可复跑的本地真跑带日期回执采集脚本与冻结回执。
5. `scripts/test-erp-stories.mjs`：新增 `us-erp-industry-templates.acc-erp-5` 判据。
6. 新增 `acceptance.yaml`、`proposal.md`、`specs/erp-industry-templates-evidence/spec.md`、`tasks.yaml`、`tasks.md`。
7. `product-blueprints/erp.yaml`：为 `us-erp-industry-templates` 登记 `links.changes: [erp-industry-templates-evidence]`，version 13→14 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。

## 判据口径

- `acc-erp-5`（三套行业模板 → 用模板初始化一个新租户 → 科目表与映射按模板生成、首笔过账按模板规则落科目）：
  `node scripts/test-erp-stories.mjs --story us-erp-industry-templates --scenario acc-erp-5` 锚定 `web/public/domains.json` erp `dossier.outcomes` 第二条与 `dossier.boundaries` 第三条（「行业模板只覆盖跨境/餐饮/仓配」）、`fd-erp-vertical-templates@20edf96` 三套 account-mapping pack 与 `fd-erp-ledger-mcp@34e8e40` 内核通用科目最小集 v1（12 科目）。三套模板各自初始化一个新租户：科目表 8 个行业科目逐项等于模板、映射 `maps_to` 全部指向内核通用科目最小集 v1、过账规则 4 动作借贷科目与映射逐项等于模板；首笔 `order.placed` 88.88 CNY 于 2026-12-29 按模板规则落科目（跨境 X-0005/X-0001、餐饮 R-0006/R-0001、仓配 SC-0004/SC-0001），按分录重算余额与 fixture 预期一致（借 88.88 / 贷 88.88 自洽）；初始化与首笔过账失败路径 fail-closed 且账本不变。
- 带日期回执：冻结 `openspec/changes/erp-industry-templates-evidence/receipts/new-tenant-template-init-2026-12-29.json`（`dated=true`、`receipt_date=2026-12-29`、`provenance.kind=local-real-run`、`ledger_commit=34e8e40...`、`templates_commit=20edf96...`）；真实模板 pack 三套 `load_mapping_pack` 行业科目 = 模板源，真实内核三套新租户 schema `seed_universal_accounts`（33 科目，含 12 科目最小集 v1、全部映射目标在册），`submit_proposal` → `confirm_proposal` 落账两行平衡，`query_balance`/`query_entries` 与模板层 `apply_mapping` 呈现逐项对账。回执如实标注本地真跑、非生产线上调用回执；故事 `status` 保持 `draft`。

## 非目标

- 不在本仓重实现 ERP 账本内核或行业模板层；不伪造线上 `fd-erp-ledger-mcp` / `fd-erp-vertical-templates` 的生产调用回执（本 change 冻结的是 local-real-run 本地真跑回执）。
- 不改 `product-blueprints/erp.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；不在本包内归档本 change。

## Impact

- 代码：`lib/erp-industry-templates.js`、`test/erp-industry-templates.test.mjs`、`test/fixtures/erp/industry-template-init.json`、`scripts/test-erp-stories.mjs`、`scripts/capture-erp-industry-template-receipt.mjs`。
- 文档/规格：`openspec/changes/erp-industry-templates-evidence/*`（含 `receipts/new-tenant-template-init-2026-12-29.json`）、`product-blueprints/erp.yaml`（links + version 14 / history）。
- 验证：`node --test test/erp-industry-templates.test.mjs`、`node scripts/test-erp-stories.mjs --story us-erp-industry-templates --scenario acc-erp-5`、`node scripts/check-story-acceptance-decl.mjs erp-industry-templates-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml`。
