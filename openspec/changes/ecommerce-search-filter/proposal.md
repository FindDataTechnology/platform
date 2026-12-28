---
lane: fix
stories:
  - us-ec-search-filter
---

# Change: ecommerce-search-filter

## Why

ecommerce 蓝图故事 `us-ec-search-filter`（按关键词与价格区间过滤目录）描述的是店面目录
API 的行为：购物者/agent 应能直接在 `GET /shop/{tenant}/products` 上按关键词与价格区间
筛选，不用全量拉取再本地过滤；无命中时返回空集并带明确「无命中」，不能报 500。店面本体
不在本仓（产品在 `erp.finddatatech.cloud/shop/`，实现落在兄弟仓 `fd-erp-vertical-api`
的 `fd_erp_vertical_api/storefront.py`，本仓只登记领域与入口）。本 change 补上两件事：

1. 兄弟仓目录读面实现：`GET /shop/{tenant}/products` 增加 `minPrice` / `maxPrice`
   价格区间过滤（与既有 `keyword` / `categoryId` 可叠加，边界含端点，十进制数值比较；
   非法/负数/非有限值回 400 `INVALID_ARGUMENT`，`minPrice > maxPrice` 视作空区间）；
   结果与全量拉取后本地过滤一致，`total`/`rows_returned` 同口径；响应顶层回显 `filters`
   并在过滤条件已生效但结果为空时标 `no_match=true` + `no_match_reason`（明确「无命中」，
   HTTP 200 空集不报 500）；价格边界纳入 ETag，过滤查询不共用全量结果的 ETag。
2. 本仓故事场景证据载体：`scripts/test-ecommerce-stories.mjs` 新增两条场景判据，
   真跑兄弟仓 `tests/test_storefront_public.py` 的两个场景用例，并登记 `acceptance.yaml`
   与蓝图 `links.changes`（不改故事正文与 draft 状态）。

## Stories

- `us-ec-search-filter` — 按关键词与价格区间过滤目录。

## What Changes

- 兄弟仓 `fd-erp-vertical-api`（本机检出）：`storefront.py` 增加 `minPrice`/`maxPrice`
  解析（`INVALID_ARGUMENT` 校验）、价格区间过滤、`filters` / `no_match` /
  `no_match_reason` 响应字段，ETag 纳入规范化价格边界；`tests/test_storefront_public.py`
  增加 acc-ec-16 / acc-ec-17 两个用例；`STOREFRONT-API.md` 补 §1.1.3 契约。
- `scripts/test-ecommerce-stories.mjs`：新增 `us-ec-search-filter.acc-ec-16` /
  `us-ec-search-filter.acc-ec-17` 两条真实运行判据（定位兄弟仓 + 仓内 venv Python，
  跑对应 pytest 用例；兄弟仓或依赖缺失时具名报红，不放绿）。
- 新增 `acceptance.yaml` 与 `specs/ecommerce-search-filter/spec.md`，两条场景以
  `command-succeeds` 绑定可复跑命令。
- 在 `product-blueprints/ecommerce.yaml` 的 `us-ec-search-filter` 故事上登记
  `links.changes: [ecommerce-search-filter]` 并追加 history v9（版本 8→9）。

## Non-goals

- 不在本仓重实现店面本体（沿蓝图 out_of_scope：「不在本仓实现店面本体」）。
- 不把故事状态改成 verified（仍为 draft，由 Tide gate/verdict 按证据判定）。