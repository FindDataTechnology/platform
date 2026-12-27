---
lane: fix
stories:
  - us-ec-catalog-truthful
---

# Change: ecommerce-catalog-truthful

## Why

ecommerce 蓝图故事 `us-ec-catalog-truthful`（目录读数忠实于库存，缺货即显示缺货）描述的是
店面目录 API 的行为：售罄 SKU 必须显示库存 0/缺货，而不是继续显示旧库存；账本不可达时
必须回明确错误态，不能拿缓存的旧库存冒充实时读数。店面本体不在本仓（产品在
`erp.finddatatech.cloud/shop/`，实现落在兄弟仓 `fd-erp-vertical-api` 的
`fd_erp_vertical_api/storefront.py`，本仓只登记领域与入口）。本 change 补上两件事：

1. 兄弟仓目录读面实现：目录商品项（列表/详情）、变体项与 ACP MCP
   `search_products`/`get_product` 增加明示可用性字段（`in_stock` / `availability`，
   与既有 `stock` 同源）；商家库存清零（`PUT /merchant/stock` qty=0）后匿名读面立即给
   `stock=0` + `in_stock=false` + `availability=out_of_stock`，价格字段不随之变化；
   变体 `stock=0` 时 `sellable=false`。库存账本 `stock-<tenant>.json` 不可读/损坏时，
   目录读面（含条件请求与 ACP MCP）返回明确错误态（HTTP 503 `UPSTREAM_UNAVAILABLE`，
   `Cache-Control: no-store` / MCP `isError:true`），不静默降级成未跟踪、不沿用旧库存。
2. 本仓故事场景证据载体：`scripts/test-ecommerce-stories.mjs` 新增两条场景判据，
   真跑兄弟仓 `tests/test_storefront_public.py` 的两个场景用例，并登记 `acceptance.yaml`
   与蓝图 `links.changes`（不改故事正文与 draft 状态）。

## Stories

- `us-ec-catalog-truthful` — 目录读数忠实于库存，缺货即显示缺货。

## What Changes

- 兄弟仓 `fd-erp-vertical-api`（本机检出）：`storefront.py` 增加严格库存账本读取
  （损坏/不可读 ⇒ `UPSTREAM_UNAVAILABLE`）与 `in_stock`/`availability` 明示字段；
  `app.py` 错误响应统一 `Cache-Control: no-store`；`tests/test_storefront_public.py`
  增加 acc-ec-12 / acc-ec-13 两个用例；`STOREFRONT-API.md` 补 §1.1.2 契约。
- `scripts/test-ecommerce-stories.mjs`：新增 `us-ec-catalog-truthful.acc-ec-12` /
  `us-ec-catalog-truthful.acc-ec-13` 两条真实运行判据（定位兄弟仓 + 仓内 venv Python，
  跑对应 pytest 用例；兄弟仓或依赖缺失时具名报红，不放绿）。
- 新增 `acceptance.yaml` 与 `specs/ecommerce-catalog-truthful/spec.md`，两条场景以
  `command-succeeds` 绑定可复跑命令。
- 在 `product-blueprints/ecommerce.yaml` 的 `us-ec-catalog-truthful` 故事上登记
  `links.changes: [ecommerce-catalog-truthful]` 并追加 history v7（版本 6→7）。

## Non-goals

- 不在本仓重实现店面本体（沿蓝图 out_of_scope：「不在本仓实现店面本体」）。
- 不把故事状态改成 verified（仍为 draft，由 Tide gate/verdict 按证据判定）。