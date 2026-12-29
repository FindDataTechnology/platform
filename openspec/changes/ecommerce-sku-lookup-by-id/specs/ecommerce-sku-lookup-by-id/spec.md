# ecommerce-sku-lookup-by-id Specification

## Purpose

为 `us-ec-sku-lookup-by-id` 故事提供契约：店面单品读面接受目录列表项中的 SKU 号（`productId`）直接取回单个商品的名称、价格与库存，数值与目录列表同源同值；不存在的 SKU 号明确返回 HTTP 404 `NOT_FOUND` 而非 200 空对象，不伪造商品；以真跑兄弟仓 `fd-erp-vertical-api` 店面 pytest 的场景判据作为证据。

## ADDED Requirements

### Requirement: 以目录中的 SKU 号精确取回单品，名称/价格/库存与目录列表一致

店面单品读面 `GET /shop/{tenant}/products/{product_id}` SHALL 接受目录列表项中的
`productId`（SKU 号 / 商品编码）直接取回单个商品，供比价/推荐脚本按需取数而无需先拉全目录；
命中且可售时 MUST 返回 HTTP 200（`ok:true`），`data` 含该 SKU 的 `productId`、`title`
（名称）、`unit_price`、`currency`、`stock`（库存）与 `in_stock` / `availability`，
且名称、价格与库存数值 MUST 与 `GET /shop/{tenant}/products` 列表项同源同值
（售罄 SKU 两边同为 `stock=0` / `in_stock=false` / `availability=out_of_stock`）。

#### Scenario: 以 catalogue 中的 SKU 号请求单品，返回名称/价格/库存且与列表一致（acc-ec-6）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-sku-lookup-by-id --scenario acc-ec-6`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：演示目录含
  SKU-DEMO-001/002/003（128/66/299 CNY，库存 12/0/5）时，逐一以 SKU 号请求单品均回
  HTTP 200 且 `title` / `unit_price` / `currency` / `stock` / `in_stock` / `availability`
  与目录列表项逐字段一致（含售罄 SKU 库存 0）

### Requirement: 不存在的 SKU 号明确返回未找到，不伪造商品

请求不在目录中的 SKU 号时，单品读面 MUST 返回 HTTP 404 `NOT_FOUND`（`ok:false`、
`error.code="NOT_FOUND"`、`rows_returned:0`、无 `data` 字段），MUST NOT 返回 HTTP 200
空对象或任何编造的商品字段；存在但不可售（无零售价 / 已下架 / 不在零售渠道）的 SKU
同样 MUST 回 404 `NOT_FOUND`，不从错误形态区分存在性。

#### Scenario: 请求不存在的 SKU 号返回明确 404 而非 200 空对象（acc-ec-7）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-sku-lookup-by-id --scenario acc-ec-7`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：不存在的 SKU 号
  （SKU-DOES-NOT-EXIST / SKU-DEMO-999）回 HTTP 404、`ok:false`、`error.code="NOT_FOUND"`、
  无 `data` 且响应不含 `title`/`unit_price` 等商品字段；无零售价/已下架 SKU（SKU-002/003）
  同为 404 `NOT_FOUND`

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ecommerce-sku-lookup-by-id`
- **THEN** 2 条场景声明 valid；`product-blueprints/ecommerce.yaml` 的 `us-ec-sku-lookup-by-id`
  的 `links.changes` 含 `ecommerce-sku-lookup-by-id`