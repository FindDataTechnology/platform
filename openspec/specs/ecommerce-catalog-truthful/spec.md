# ecommerce-catalog-truthful Specification

## Purpose
约束店面目录读面（列表/详情与 ACP MCP）的库存忠实度：售罄 SKU 必须明示缺货且价格字段不变，
库存账本不可达/损坏时必须返回明确错误态，而不是拿缓存的旧库存冒充实时读数。

## Requirements

### Requirement: 售罄 SKU 在匿名目录读面显示缺货 / 库存 0

店面目录读面（`GET /shop/{tenant}/products` 与 `GET /shop/{tenant}/products/{product_id}`）
以及 ACP MCP `search_products` / `get_product` 的每个商品项 SHALL 带与库存账本同源的明示
可用性字段：`stock`（未跟踪为 `null`）、`in_stock`（`true`/`false`/`null`）与
`availability`（`in_stock`/`out_of_stock`/`unknown`）。库存账本侧把某 SKU 库存清零后，
紧随其后的匿名目录读数 MUST 给该 SKU `stock=0`、`in_stock=false`、
`availability=out_of_stock`，且 `unit_price` / `currency` / `price_source` 等价格字段
MUST NOT 随之变化；带旧 ETag 的条件请求 MUST NOT 返回 304 旧库存。变体 `stock=0` 时
`sellable` MUST 为 `false`。

#### Scenario: 库存清零后匿名 GET 目录显示缺货且价格不变（acc-ec-12）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-catalog-truthful --scenario acc-ec-12`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：SKU-001 库存 5 → 0 后
  匿名列表/详情/ACP MCP 均给 `stock=0` + `in_stock=false` + `availability=out_of_stock`，
  价格字段（`unit_price`/`currency`/`price_source`）与清零前一致，旧 ETag 条件请求回 200 新读数

### Requirement: 库存账本不可达时目录返回明确错误态，不返回旧库存

库存账本 `stock-<tenant>.json` 不可读、JSON 损坏或形态/数量非法时，店面目录读面 MUST
返回明确错误态（HTTP 503 `UPSTREAM_UNAVAILABLE`、`ok:false`、`Cache-Control: no-store`），
MUST NOT 返回缓存的旧库存或静默降级成未跟踪读数；带旧 ETag 的条件请求同样 MUST 回错误态
而非 304；ACP MCP 读面 MUST 回 `isError:true`。账本恢复可读后读面 MUST 恢复正常。

#### Scenario: 库存账本不可达时 agent 请求目录拿到明确错误态（acc-ec-13）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-catalog-truthful --scenario acc-ec-13`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：账本损坏/不可读时
  列表与详情均 503 `UPSTREAM_UNAVAILABLE` 且 `no-store`、错误体不含旧库存数值；
  旧 ETag 条件请求仍 503；ACP MCP `isError:true`；账本恢复后目录可读

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ecommerce-catalog-truthful`
- **THEN** 2 条场景声明 valid；`product-blueprints/ecommerce.yaml` 的
  `us-ec-catalog-truthful` 的 `links.changes` 含 `ecommerce-catalog-truthful`
