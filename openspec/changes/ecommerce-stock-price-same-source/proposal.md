---
lane: fix
stories:
  - us-ec-stock-price-same-source
---

# Change: ecommerce-stock-price-same-source

## Why

ecommerce 蓝图故事 `us-ec-stock-price-same-source`（商品、价格与库存同源可被 agent 直接调）
要求目录 API 返回的价格与库存与账本/库存系统同源，agent 做的比价与推荐基于真数据而非
缓存副本。店面本体不在本仓（产品在 `erp.finddatatech.cloud/shop/`，实现落在兄弟仓
`fd-erp-vertical-api` 的 `fd_erp_vertical_api/storefront.py`，本仓只登记领域与入口）：
目录读面的 `unit_price`/`currency`/`price_source` 每次经 `PricingRuleBook.resolve_retail_price`
取自零售价规则账本 `pricing-rules-<tenant>.jsonl`，`stock` 每次取自商家库存账本
`stock-<tenant>.json`（与 `GET /shop/{tenant}/merchant/stock` 同源）；但仓内没有带日期的
同源对照回执，acc-ec-5 明示「拿到前本场景不可判过」。本 change 补上证据与可复跑判据：

1. 兄弟仓 `fd-erp-vertical-api`：`tests/test_storefront_public.py` 增加 acc-ec-5
   （`test_catalog_price_and_stock_match_ledger_side_readings`），真走 HTTP 路由对比
   目录列表/单品/ACP MCP 的 SKU 价格与库存值和账本侧读数（商家库存 API + 落盘
   `stock-<tenant>.json`；`PricingRuleBook.confirmed_rules("retail")` /
   `resolve_retail_price` + 落盘 `pricing-rules-<tenant>.jsonl`），断言两侧数值逐字段一致，
   并在账本侧改价（supersede + 新规则确认）与改库存后立即复读目录，确认拿到同一新值
   而非缓存副本；`STOREFRONT-API.md` 补 §1.1.5 契约。不改变既有读面行为。
2. 本仓带日期同源对照回执：`scripts/capture-ecommerce-same-source.mjs` 真跑兄弟仓店面路由
   （TestClient + 临时数据目录 + 种子演示 SKU-DEMO-001/002/003），生成
   `receipts/catalog-ledger-same-source-2026-12-29.json`（明确标注本地真跑、非生产数据），
   记录逐 SKU 两侧价格/库存对照与账本侧更新后复测结果。
3. 本仓故事场景证据载体：`scripts/test-ecommerce-stories.mjs` 新增
   `us-ec-stock-price-same-source.acc-ec-5` 判据，真跑上述兄弟仓 pytest 并核对带日期回执，
   登记 `acceptance.yaml` 与蓝图 `links.changes`（不改故事正文与 draft 状态）。

## Stories

- `us-ec-stock-price-same-source` — 商品、价格与库存同源可被 agent 直接调。

## What Changes

- 兄弟仓 `fd-erp-vertical-api`（本机检出）：`tests/test_storefront_public.py` 增加
  acc-ec-5 场景用例；`STOREFRONT-API.md` 补 §1.1.5 同源契约。
- `scripts/capture-ecommerce-same-source.mjs` 与
  `openspec/changes/ecommerce-stock-price-same-source/receipts/catalog-ledger-same-source-2026-12-29.json`：
  真实跑兄弟仓店面路由（TestClient + 临时数据目录 + 演示 SKU）采集的带日期同源对照回执。
- `scripts/test-ecommerce-stories.mjs`：新增 `us-ec-stock-price-same-source.acc-ec-5`
  真实运行判据（跑兄弟仓 pytest 用例 + 核对带日期回执；兄弟仓或回执缺失时具名报红，不放绿）。
- 新增 `acceptance.yaml` 与 `specs/ecommerce-stock-price-same-source/spec.md`，场景以
  `command-succeeds` 绑定可复跑命令。
- 在 `product-blueprints/ecommerce.yaml` 的 `us-ec-stock-price-same-source` 故事上登记
  `links.changes: [ecommerce-stock-price-same-source]` 并追加 history v10（版本 9→10）。

## Non-goals

- 不在本仓重实现店面本体（沿蓝图 out_of_scope：「不在本仓实现店面本体」）。
- 不改目录读面既有行为或缓存策略。
- 不把故事状态改成 verified（仍为 draft，由 Tide gate/verdict 按证据判定）。