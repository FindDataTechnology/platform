# ecommerce-catalog-freshness Specification

## Purpose

ecommerce 蓝图故事 us-ec-catalog-freshness（目录读数带采集时点，过旧明确标注）描述的是店面目录 API 的行为：agent 比价脚本需要从目录响应判断读到的是不是实时库存/价格。店面本体不在本仓（产品在 erp.finddatatech.cloud/shop/，实现落在兄弟仓 fd-erp-vertical-api 的 fd_erp_vertical_api/storefront.py，本仓只登记领域与入口）。

## ADDED Requirements

### Requirement: 目录响应带生成时点与数据时点，过旧读数显式标注

店面目录读面（`GET /shop/{tenant}/products` 与 `GET /shop/{tenant}/products/{product_id}`）
SHALL 在响应顶层带 `generated_at`（响应生成时点）与 `data_as_of`（目录所读主数据/零售价/库存
源数据档最近更新时点）；两者差值超过阈值（默认 300 秒，可由
`ERP_STOREFRONT_FRESHNESS_MAX_AGE_SECONDS` 配置）时，`stale` MUST 为 `true` 并附
`stale_reason`（明确标注过期读数而非静默返回），且响应 `Cache-Control` MUST 为 `no-store`。

#### Scenario: 任一目录响应含数据时点，过旧带过期标注

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-catalog-freshness --scenario acc-ec-14`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：列表与详情响应含
  `generated_at` / `data_as_of` / `stale` / `stale_threshold_seconds`；源数据档拨到阈值外后
  `stale=true` 且 `stale_reason` 含「超过阈值」，详情同样标注，不再沉默返回

### Requirement: 账本侧改价后目录读到新价且数据时点随之更新

账本侧（零售取价规则簿）确认新价格后，紧随其后的目录读面 MUST 返回新价、新的
`data_as_of` 与新 ETag；带旧 ETag 的条件请求 MUST NOT 返回 304 旧读数。

#### Scenario: 刚更新 SKU 价格后读目录拿到新价与更新后的数据时点

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-catalog-freshness --scenario acc-ec-15`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：SKU-001 零售价 99.00 →
  123.45 后列表读到 123.45、`data_as_of` 前进、ETag 变化、旧 If-None-Match 返回 200 新读数、
  详情同步新价与更新后的数据时点

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ecommerce-catalog-freshness`
- **THEN** 2 条场景声明 valid；`product-blueprints/ecommerce.yaml` 的 `us-ec-catalog-freshness`
  的 `links.changes` 含 `ecommerce-catalog-freshness`
