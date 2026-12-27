---
lane: fix
stories:
  - us-ec-catalog-freshness
---

# Change: ecommerce-catalog-freshness

## Why

ecommerce 蓝图故事 `us-ec-catalog-freshness`（目录读数带采集时点，过旧明确标注）描述的是
店面目录 API 的行为：agent 比价脚本需要从目录响应判断读到的是不是实时库存/价格。
店面本体不在本仓（产品在 `erp.finddatatech.cloud/shop/`，实现落在兄弟仓
`fd-erp-vertical-api` 的 `fd_erp_vertical_api/storefront.py`，本仓只登记领域与入口）。
本 change 补上两件事：

1. 兄弟仓目录读面实现：`GET /shop/{tenant}/products` 与 `GET /shop/{tenant}/products/{product_id}`
   顶层带 `generated_at`（生成时点）、`data_as_of`（数据时点）与 `stale`（过旧标注）；
   `data_as_of` 距生成时点超过阈值（默认 300s，可配）时 `stale=true` 并附 `stale_reason`，
   过旧响应 `Cache-Control: no-store`，绝不静默返回；ETag 纳入源数据档最近更新时间戳，
   账本侧改价后条件请求不会拿旧 304 冒充新读数。
2. 本仓故事场景证据载体：`scripts/test-ecommerce-stories.mjs` 新增两条场景判据，
   真跑兄弟仓 `tests/test_storefront_public.py` 的两个场景用例，并登记 `acceptance.yaml`
   与蓝图 `links.changes`（不改故事正文与 draft 状态）。

## Stories

- `us-ec-catalog-freshness` — 目录读数带采集时点，过旧明确标注。

## What Changes

- 兄弟仓 `fd-erp-vertical-api`（本机检出）：`storefront.py` 增加目录读数新鲜度字段与
  ETag 刷新因子、`config.py` 增加 `ERP_STOREFRONT_FRESHNESS_MAX_AGE_SECONDS`（默认 300）、
  `tests/test_storefront_public.py` 增加 acc-ec-14 / acc-ec-15 两个用例、`STOREFRONT-API.md` 补契约。
- `scripts/test-ecommerce-stories.mjs`：新增 `us-ec-catalog-freshness.acc-ec-14` /
  `us-ec-catalog-freshness.acc-ec-15` 两条真实运行判据（定位兄弟仓 + 仓内 venv Python，
  跑对应 pytest 用例；兄弟仓或依赖缺失时具名报红，不放绿）。
- 新增 `acceptance.yaml` 与 `specs/ecommerce-catalog-freshness/spec.md`，两条场景以
  `command-succeeds` 绑定可复跑命令。
- 在 `product-blueprints/ecommerce.yaml` 的 `us-ec-catalog-freshness` 故事上登记
  `links.changes: [ecommerce-catalog-freshness]` 并追加 history v6（版本 5→6）。

## Non-goals

- 不在本仓重实现店面本体（沿蓝图 out_of_scope：「不在本仓实现店面本体」）。
- 不把故事状态改成 verified（仍为 draft，由 Tide gate/verdict 按证据判定）。
