# erp-industry-templates-evidence Specification

## Purpose

erp 蓝图 `us-erp-industry-templates`（换行业用模板，不重做科目与规则）的验收证据契约：以 `web/public/domains.json` erp `dossier.outcomes` 第二条（跨境/餐饮等行业对账模板可直接套用）、`dossier.boundaries` 第三条（行业模板只覆盖跨境/餐饮/仓配），`fd-erp-vertical-templates@20edf96` 三套 account-mapping pack、`fd-erp-ledger-mcp@34e8e40` 内核通用科目最小集 v1 与带日期本地真跑回执 `receipts/new-tenant-template-init-2026-12-29.json`（`provenance.kind=local-real-run`，非生产线上调用回执）为证据源，经 `scripts/test-erp-stories.mjs` 的 `us-erp-industry-templates.acc-erp-5` 判据复跑；`acceptance.yaml` 声明 1 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 用行业模板初始化新租户时科目表、映射与过账规则按模板生成且回执带日期
`us-erp-industry-templates` SHALL 以 `lib/erp-industry-templates.js`（复用 `initializeTenantFromTemplate`）与 `scripts/test-erp-stories.mjs` 的 `us-erp-industry-templates.acc-erp-5` 判据为证据：三套行业模板（跨境 crossborder / 餐饮 restaurant / 仓配 warehousing）之一初始化新租户 MUST 生成与模板逐项一致的科目表（8 科目）、映射（`maps_to` 指向内核通用科目最小集 v1）与过账规则（4 动作借贷科目）；初始化回执 MUST 带日期 `initializedAt`（2026-12-29）与确定性摘要；未知模板 / 已存在租户 / 缺日期 / 非法日期 fail-closed 且 store 不变。

#### Scenario: 三套模板各自初始化一个新租户（newco_crossborder/newco_restaurant/newco_warehousing）
- **GIVEN** 三套行业模板（`dossier.outcomes[1]` 与 `dossier.boundaries[2]`），`test/fixtures/erp/industry-template-init.json` 的三套新租户样本与 `initialized_at=2026-12-29`
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-industry-templates --scenario acc-erp-5`
- **THEN** 退出 0 并输出 `pass us-erp-industry-templates.acc-erp-5`：三者科目表分别 `X-0001..X-0008` / `R-0001..R-0007+K-1401` / `SC-0001..SC-0008` 逐项等于模板，映射全部指向通用科目最小集 v1（12 科目），过账规则 4 动作逐项等于模板；初始化回执 `dated=true`、`initializedAt=2026-12-29`、`receiptDigest` 合法；未知模板 `UNKNOWN_TEMPLATE`、已存在租户 `TENANT_EXISTS`、缺日期 `INITIALIZED_AT_REQUIRED`、非法日期 `INVALID_DATE` 拒绝且 store 不变

### Requirement: 新租户首笔过账按模板规则落科目且借贷平衡、余额由分录重算
`us-erp-industry-templates` SHALL 以 `lib/erp-industry-templates.js`（`postFirstEntry`）与 `queryTenantBalances` 为口径：新租户首笔过账 MUST 按模板过账规则落借/贷科目（科目在租户科目表内、mapsTo 与模板映射一致、两行等额平衡），append-only 追加进 `tenant.entries`；重复分录 id 与未模板初始化/非法事件 MUST fail-closed 且账本不变；余额 MUST 由已入账分录确定性重算。

#### Scenario: 三套模板新租户首笔 order.placed 88.88 CNY 按模板规则落科目并余额自洽
- **GIVEN** 三套模板新租户 2026-12-29 初始化完成、首笔事件 `order.placed` 88.88 CNY（跨境 `FIRST-CB-0001` / 餐饮 `FIRST-RS-0001` / 仓配 `FIRST-WH-0001`）
- **WHEN** 判据对每个新租户执行首笔过账并回查余额
- **THEN** 首笔分录落账科目分别为跨境 `X-0005/X-0001`（→内核 `1100/4000`）、餐饮 `R-0006/R-0001`（→`1100/4000`）、仓配 `SC-0004/SC-0001`（→`1100/4000`），借方 88.88 / 贷方 88.88 平衡；分录 append-only 追加（`entryId=<tenant>:order.placed:<ref>`）；按分录重算余额与 fixture 预期一致（如跨境 X-0005 借 88.88 余 88.88、X-0001 贷 88.88 余 -88.88，借合计 88.88 = 贷合计 88.88）；重复分录 `DUPLICATE_ENTRY_ID`、未知租户 `UNKNOWN_TENANT`、未模板初始化 `NOT_TEMPLATE_INITIALIZED`、缺发生日期 `OCCURRED_AT_REQUIRED`、非法日期 `INVALID_DATE` 拒绝且账本不变

### Requirement: 2026-12-29 本地真跑带日期回执（local-real-run）与模板/内核/fixture 同源对账
`us-erp-industry-templates` SHALL 冻结 2026-12-29 带日期回执 `openspec/changes/erp-industry-templates-evidence/receipts/new-tenant-template-init-2026-12-29.json`，如实标注 `provenance.kind=local-real-run`（真实 `fd-erp-vertical-templates@20edf96` 模板 pack + 真实 `fd-erp-ledger-mcp@34e8e40` 内核 + 真实 PostgreSQL 临时库，采集后 DROP；非生产线上调用回执），并由判据逐项对账。

#### Scenario: 本地真跑回执三套模板新租户真实内核 seed 与首笔过账平衡、模板呈现落回规则行业科目
- **WHEN** 判据读取带日期回执并复跑仓内口径器
- **THEN** 回执 `dated=true`、`receipt_date=2026-12-29`、`initialized_at=2026-12-29`、`provenance.kind=local-real-run`，含 `templates_commit=20edf96...` 与 `ledger_commit=34e8e40...`；三套模板各自新租户 schema 真实内核 `seed_universal_accounts`（33 科目，含 12 科目最小集 v1、全部映射目标在册）→ `submit_proposal` → `confirm_proposal` 首笔两行平衡（1100 借 88.88 / 4000 贷 88.88），`query_balance` 读数与 `apply_mapping` 模板呈现逐项一致（跨境 X-0005/X-0001、餐饮 R-0006/R-0001、仓配 SC-0004/SC-0001，未映射余额为空）；回执与模板源/fixture 同源一致，故事 `status` 保持 `draft`

### Requirement: us-erp-industry-templates 场景声明与蓝图双侧登记
`erp-industry-templates-evidence` SHALL 在 `acceptance.yaml` 声明 `us-erp-industry-templates` 的 `acc-erp-5` 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-erp-industry-templates 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-industry-templates-evidence`
- **THEN** 退出 0，1 条 dotted 场景声明（`us-erp-industry-templates.acc-erp-5`）valid；`product-blueprints/erp.yaml` 的 `us-erp-industry-templates` 的 `links.changes` 含 `erp-industry-templates-evidence`，且 `status` 仍为 draft
