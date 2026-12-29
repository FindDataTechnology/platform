# Tasks: ecommerce-sku-lookup-by-id

## 1. 实现与证据载体

- [x] 1.1 兄弟仓 `fd-erp-vertical-api` 单品读面 `GET /shop/{tenant}/products/{product_id}` 按目录 SKU 号（`productId`）直接取回单品，名称/价格/库存与目录列表一致（含售罄库存 0），不存在/不可售 SKU 回 404 `NOT_FOUND` 不伪造商品；`tests/test_storefront_public.py` 的 `test_sku_lookup_by_id_matches_catalog` / `test_sku_lookup_missing_returns_not_found` 为 acc-ec-6 / acc-ec-7 真跑用例；`STOREFRONT-API.md` §1.1.4 契约
- [x] 1.2 本仓 `scripts/test-ecommerce-stories.mjs` 新增 `us-ec-sku-lookup-by-id.acc-ec-6` / `us-ec-sku-lookup-by-id.acc-ec-7` 真跑 pytest 判据；`product-blueprints/ecommerce.yaml` 的 `us-ec-sku-lookup-by-id` 登记 `links.changes: [ecommerce-sku-lookup-by-id]`（version 11→12，status 保持 draft）；新增 `acceptance.yaml` 与 `specs/ecommerce-sku-lookup-by-id/spec.md`

## 2. 验证

- [x] 2.1 `node scripts/test-ecommerce-stories.mjs --story us-ec-sku-lookup-by-id --scenario acc-ec-6` 与 `--scenario acc-ec-7` 均 pass（真跑兄弟仓 `tests/test_storefront_public.py` 对应 pytest 用例）
- [x] 2.2 `node scripts/check-story-acceptance-decl.mjs ecommerce-sku-lookup-by-id` → 2 scenario declaration(s) valid
- [x] 2.3 `openspec validate ecommerce-sku-lookup-by-id --strict`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ecommerce.yaml` 与 `git diff --check` 通过