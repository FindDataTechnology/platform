# ecommerce-stock-price-same-source Specification

## Purpose

为 `us-ec-stock-price-same-source` 故事提供契约：目录 API（列表/单品/ACP MCP）返回的
SKU 价格与库存与零售价规则账本、商家库存账本同源，账本侧改价/改库存后目录立即给出
同一新值而非缓存副本，并以真跑兄弟仓店面 pytest 与带日期同源对照回执作为场景证据。

## ADDED Requirements

### Requirement: 目录 API 的 SKU 价格与库存同源于账本/库存侧读数

目录读面 `GET /shop/{tenant}/products`、`GET /shop/{tenant}/products/{product_id}` 与
ACP MCP `search_products` / `get_product` SHALL 与 ERP 线共享同一账本底座取数：
`unit_price` / `currency` / `price_source` 取自零售价规则账本 `pricing-rules-<tenant>.jsonl`
（`PricingRuleBook.resolve_retail_price`），`stock` / `in_stock` / `availability` 取自商家
库存账本 `stock-<tenant>.json`（与 `GET /shop/{tenant}/merchant/stock` 同源）。每个 SKU
的价格与库存数值 MUST 与账本/库存侧读数逐字段一致；账本侧改价或改库存后，紧随的目录
读面 MUST 立即返回同一新值，MUST NOT 返回缓存的旧副本。

#### Scenario: 对比目录 API 的 SKU 价格与库存值和库存/账本侧读数，两侧一致（acc-ec-5）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-stock-price-same-source --scenario acc-ec-5`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例
  `test_catalog_price_and_stock_match_ledger_side_readings`：演示目录
  SKU-DEMO-001/002/003（价格 128/66/299 CNY，库存 12/0/5）在目录列表、单品与 ACP MCP
  三面的 `unit_price` / `currency` / `price_source` 与零售价规则账本读数一致，
  `stock` 与 `GET /merchant/stock` 及 `stock-<tenant>.json` 一致；账本侧把 SKU-DEMO-001
  改价为 138.5、改库存为 7 后，目录列表与单品立即给出 138.5 / 7 且与账本侧仍一致

### Requirement: 仓内保留带日期的同源对照回执，作为 acc-ec-5 的可判证据

仓库 SHALL 保留一份带日期的同源对照回执（JSON），由真跑兄弟仓店面路由（TestClient +
临时数据目录 + 种子演示 SKU，本地真跑、非生产数据）采集：回执 MUST 带 `story`、
`receipt_date`（2026-12-29）、`captured_at`、可核对的来源说明、逐 SKU 的目录侧与账本侧
价格/库存数值及 `price_match` / `stock_match` / `matches` 布尔判定、`all_match=true`
与账本侧更新后复测 `matches=true`；任一 SKU 两侧数值不一致或回执缺失时判据 MUST 判红。

#### Scenario: 带日期同源对照回执存在且逐 SKU 一致

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-stock-price-same-source --scenario acc-ec-5`
- **THEN** 退出 0；核对
  `openspec/changes/archive/2026-12-29-ecommerce-stock-price-same-source/receipts/catalog-ledger-same-source-2026-12-29.json`：
  `receipt_date=2026-12-29`、≥3 个 SKU 的 `catalog` 与 `ledger_side` 价格/库存数值相等、
  `price_match` / `stock_match` / `matches` / `detail.matches_catalog` 全为 `true`、
  `all_match=true`、`post_ledger_update.matches=true` 且数值确有变化（非缓存副本）

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ecommerce-stock-price-same-source`
- **THEN** 1 条场景声明 valid；`product-blueprints/ecommerce.yaml` 的
  `us-ec-stock-price-same-source` 的 `links.changes` 含 `ecommerce-stock-price-same-source`