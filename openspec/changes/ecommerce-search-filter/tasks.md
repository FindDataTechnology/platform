# Tasks: ecommerce-search-filter

## 1. 实现与证据载体

- [x] 1.1 兄弟仓 `fd-erp-vertical-api` 的 `storefront.py` 为 `GET /shop/{tenant}/products` 增加 `minPrice` / `maxPrice` 价格区间过滤（含端点、十进制比较、可与 `keyword` / `categoryId` / 排序 / 分页叠加）、`filters` / `no_match` / `no_match_reason` 响应字段与价格边界进 ETag；`tests/test_storefront_public.py` 增加 acc-ec-16 / acc-ec-17 两个 pytest 用例；`STOREFRONT-API.md` 补 §1.1.3 契约
- [x] 1.2 本仓 `scripts/test-ecommerce-stories.mjs` 新增 `acc-ec-16` / `acc-ec-17` 真跑 pytest 判据；`product-blueprints/ecommerce.yaml` 的 `us-ec-search-filter` 登记 `links.changes: [ecommerce-search-filter]`（version 8→9，status 保持 draft）；新增 `acceptance.yaml` 与 `specs/ecommerce-search-filter/spec.md`

## 2. 验证

- [x] 2.1 `node scripts/check-story-acceptance-decl.mjs ecommerce-search-filter` → 2 scenario declaration(s) valid
- [x] 2.2 `node scripts/test-ecommerce-stories.mjs --story us-ec-search-filter --scenario acc-ec-16` 与 `--scenario acc-ec-17` 均 pass（真跑兄弟仓 `tests/test_storefront_public.py` 对应 pytest 用例）
- [x] 2.3 `openspec validate ecommerce-search-filter --strict`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ecommerce.yaml` 与 `git diff --check` 通过