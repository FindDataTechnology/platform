# ecommerce-tenant-onboarding Specification

## Purpose

为 `us-ec-tenant-onboarding` 故事提供契约：新租户开通店面路径是配置动作——开通带初始商品的新租户后，`GET /shop/{tenant}/products` 立即可匿名读并返回该租户自己的商品；未开通（未登记/禁用/非法 slug/坏档）一律 404 `NOT_FOUND` 且不串他租户数据；尚无商品的新租户匿名读目录回 200 空集并明示「目录为空」；以真跑兄弟仓 `fd-erp-vertical-api` 店面 pytest 的场景判据作为证据。

## ADDED Requirements

### Requirement: 新租户开通是配置动作，开通后新租户路径立即可匿名读且不串数据

店面公开目录读面 SHALL 按数据目录的租户册 `storefront-tenants.json` 放行已开通租户（每次请求现读，开通即生效、无需改代码或重启）；已开通租户匿名读返回其自己的商品，未开通（未登记/禁用/非法 slug/坏档）一律 404 `NOT_FOUND` 且不串他租户数据；非法开通配置整单拒绝，不产生半截租户册。

#### Scenario: 开通带初始商品的新租户后匿名读立即返回其商品，未开通租户 404 不串数据（acc-ec-to-1）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-tenant-onboarding --scenario acc-ec-to-1`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：演示店面绑定租户匿名读
  仍 200 返回既有 SKU；未开通租户路径开通前为 404；用配置档 + CLI 开通带 2 个初始商品
  （含售罄 SKU 库存 0）的新租户后，同一进程紧随其后的匿名读立即回 200 并返回新租户商品
  与正确价格/库存/可售状态，单品读面同样可取；绑定租户目录不变且新租户看不到绑定租户 SKU；
  未开通租户（ghost / 同名他租户）路径一律 404 `NOT_FOUND` 且错误体不含任何商品字段；
  同配置重复开通幂等

### Requirement: 尚无商品的新开通租户匿名读目录返回空集并明示「目录为空」

已开通但尚无在售商品的租户，匿名 `GET /shop/{tenant}/products` MUST 返回 HTTP 200 空集（`data:[]`、`rows_returned:0`、`total:0`）并在顶层标 `catalog_empty:true` 与含「目录为空」的 `catalog_empty_reason`，`no_match` 为 `false`；MUST NOT 报 500，也 MUST NOT 回他租户商品。

#### Scenario: 开通无商品租户后匿名读目录返回 200 空集并明示目录为空（acc-ec-to-2）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-tenant-onboarding --scenario acc-ec-to-2`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：用配置档开通
  `products: []` 的新租户后，匿名读 `/shop/<tenant>/products` 回 200、`ok:true`、
  `data:[]`、`rows_returned:0`、`total:0`、`catalog_empty:true`、
  `catalog_empty_reason` 含「目录为空」、`no_match:false`，响应体不含任何他租户或既有 SKU；
  单品详情与未开通租户路径回 404

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ecommerce-tenant-onboarding`
- **THEN** 2 条场景声明 valid；`product-blueprints/ecommerce.yaml` 的
  `us-ec-tenant-onboarding` 的 `links.changes` 含 `ecommerce-tenant-onboarding`