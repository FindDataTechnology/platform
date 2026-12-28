# Tasks: ecommerce-stock-price-same-source

## 1. 实现与证据载体

- [x] 1.1 兄弟仓 `fd-erp-vertical-api` 的 `tests/test_storefront_public.py` 含 acc-ec-5 用例（`test_catalog_price_and_stock_match_ledger_side_readings`）真走 HTTP 路由对比目录列表/单品/ACP MCP 与账本/库存侧读数，`STOREFRONT-API.md` 补 §1.1.5 同源契约
- [x] 1.2 本仓 `scripts/capture-ecommerce-same-source.mjs` 真跑兄弟仓店面路由生成带日期同源对照回执 `receipts/catalog-ledger-same-source-2026-12-29.json`；`scripts/test-ecommerce-stories.mjs` 新增 `us-ec-stock-price-same-source.acc-ec-5` 真跑判据；`product-blueprints/ecommerce.yaml` 的 `us-ec-stock-price-same-source` 登记 `links.changes: [ecommerce-stock-price-same-source]`（version 9→10，status 保持 draft）；新增 `acceptance.yaml` 与 `specs/ecommerce-stock-price-same-source/spec.md`

## 2. 验证

- [x] 2.1 `node scripts/capture-ecommerce-same-source.mjs` → 生成带日期回执（3 SKU，all_match=true）
- [x] 2.2 `node scripts/test-ecommerce-stories.mjs --story us-ec-stock-price-same-source --scenario acc-ec-5` → pass（真跑兄弟仓 pytest 用例 + 核对回执）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs ecommerce-stock-price-same-source` → 1 scenario declaration(s) valid
- [x] 2.4 `openspec validate ecommerce-stock-price-same-source --strict`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ecommerce.yaml` 与 `git diff --check` 通过