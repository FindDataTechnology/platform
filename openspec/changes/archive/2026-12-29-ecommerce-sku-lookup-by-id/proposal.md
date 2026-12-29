---
lane: fix
stories:
  - us-ec-sku-lookup-by-id
---

# Change: ecommerce-sku-lookup-by-id

## Why

ecommerce 蓝图故事 `us-ec-sku-lookup-by-id`（按 SKU 号精确取回单品，比价脚本不必拉全目录）
描述的是店面目录 API 的行为：AI agent 用 SKU 号直接取回单个商品的名称、价格与库存，
比价/推荐脚本按需取数，不用整目录扫描；不存在的 SKU 号必须明确返回未找到（非 200 空对象），
不伪造商品。店面本体不在本仓（产品在 `erp.finddatatech.cloud/shop/`，实现落在兄弟仓
`fd-erp-vertical-api` 的 `fd_erp_vertical_api/storefront.py`，本仓只登记领域与入口）。
本 change 补齐该故事的两条场景证据与可复跑判据：

1. 兄弟仓单品读面场景证据：`GET /shop/{tenant}/products/{product_id}` 按目录 SKU 号
   （catalogue 项 `productId`）直接取回单品，名称/价格/库存与目录列表同源同值
   （同一 `_card` 取数，含售罄库存 0 / `availability=out_of_stock`）；不存在或不可售的
   SKU 号回 HTTP 404 `NOT_FOUND`（`ok:false`、`rows_returned:0`、无 `data` 字段），
   非 200 空对象、不伪造商品。对应真跑 pytest 用例
   （`test_sku_lookup_by_id_matches_catalog` / `test_sku_lookup_missing_returns_not_found`）
   与 `STOREFRONT-API.md` §1.1.4 契约已就位。
2. 本仓故事场景证据载体：`scripts/test-ecommerce-stories.mjs` 新增两条场景判据，
   真跑兄弟仓 `tests/test_storefront_public.py` 的两个场景用例，并登记 `acceptance.yaml`
   与蓝图 `links.changes`（不改故事正文与 draft 状态）。

## Stories

- `us-ec-sku-lookup-by-id` — 按 SKU 号精确取回单品，比价脚本不必拉全目录。

## What Changes

- 兄弟仓 `fd-erp-vertical-api`（本机共享检出，已有实现与用例，不在本仓重复实现）：
  `tests/test_storefront_public.py` 的 acc-ec-6（`test_sku_lookup_by_id_matches_catalog`）
  与 acc-ec-7（`test_sku_lookup_missing_returns_not_found`）两个用例；`STOREFRONT-API.md`
  §1.1.4 契约（单品按 SKU 号读取与 404 口径）。
- `scripts/test-ecommerce-stories.mjs`：新增 `us-ec-sku-lookup-by-id.acc-ec-6` /
  `us-ec-sku-lookup-by-id.acc-ec-7` 两条真实运行判据（定位兄弟仓 + 仓内 venv Python，
  跑对应 pytest 用例；兄弟仓或依赖缺失时具名报红，不放绿）。
- 新增 `acceptance.yaml` 与 `specs/ecommerce-sku-lookup-by-id/spec.md`，两条场景以
  `command-succeeds` 绑定可复跑命令。
- 在 `product-blueprints/ecommerce.yaml` 的 `us-ec-sku-lookup-by-id` 故事上登记
  `links.changes: [ecommerce-sku-lookup-by-id]` 并追加 history v12（版本 11→12）。

## Non-goals

- 不在本仓重实现店面本体（沿蓝图 out_of_scope：「不在本仓实现店面本体」）。
- 不把故事状态改成 verified（仍为 draft，由 Tide gate/verdict 按证据判定）。