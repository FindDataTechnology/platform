# ecommerce-search-filter Specification

## Purpose
约束 ecommerce 蓝图故事 us-ec-search-filter（按关键词与价格区间过滤目录）：店面目录读面
`GET /shop/{tenant}/products` 支持 `minPrice` / `maxPrice` 价格区间过滤并与 `keyword` /
`categoryId` 叠加生效，结果与全量拉取后本地过滤一致；无命中返回 200 空集并明确标注
「无命中」，畸形/负数价格参数回 400 `INVALID_ARGUMENT` 而不报 500。店面本体在兄弟仓
fd-erp-vertical-api，本仓以 `scripts/test-ecommerce-stories.mjs` 真跑其 pytest 场景取证。

## Requirements

### Requirement: 目录接口按关键词与价格区间过滤，结果与全量过滤一致

店面目录读面 `GET /shop/{tenant}/products` SHALL 支持查询参数 `minPrice` / `maxPrice`
（十进制非负数字，按 `unit_price` 过滤，边界含端点，可只给单边），并与既有 `keyword`
（标题或商品编码匹配）、`categoryId`、`sort`、`offset/limit` 叠加生效。区间内 SKU 集合与
条数（`total` / `rows_returned`）MUST 与全量拉取目录后本地按同一条件过滤的结果一致；
响应顶层 MUST 回显生效的过滤条件 `filters`，且价格边界 MUST 纳入 ETag（不同过滤条件不共用
同一 ETag，带旧 ETag 的条件请求不得拿 304 冒充区间结果）。非法/负数/非有限价格参数 MUST
返回 HTTP 400 `INVALID_ARGUMENT`（不是 500）；`minPrice > maxPrice` 视作空区间返回空集。

#### Scenario: 按价格区间查询只返回区间内 SKU，条数与全量过滤一致（acc-ec-16）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-search-filter --scenario acc-ec-16`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：演示目录含 4 个不同价位
  SKU（29/99/159/499）时，`minPrice=50&maxPrice=200` 只返回 99/159 两个 SKU，集合与条数
  与全量拉取后本地过滤一致；边界含端点；关键词与区间可叠加；分页 `total` 与过滤后一致；
  区间查询 ETag ≠ 全量查询 ETag

### Requirement: 无命中的过滤条件返回空集并带明确「无命中」，不报 500

过滤条件已生效但没有任何匹配商品时，目录读面 MUST 返回 HTTP 200 空集（`ok:true`、
`data:[]`、`rows_returned:0`、`total:0`），并在响应顶层标 `no_match:true` 且附
`no_match_reason`（含明确中文「无命中」）；有命中时 `no_match` MUST 为 `false` 且不带
`no_match_reason`。畸形/负数价格参数 MUST 回 400 `INVALID_ARGUMENT`，绝不报 500。

#### Scenario: 无命中查询返回 200 空集且明确标注无命中（acc-ec-17）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-search-filter --scenario acc-ec-17`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：无命中价格区间、
  无命中关键词与倒置区间均返回 200 空集 + `no_match=true` + `no_match_reason` 含「无命中」；
  畸形/负数/NaN/Infinity 价格参数回 400 `INVALID_ARGUMENT`；有命中查询 `no_match=false`

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ecommerce-search-filter`
- **THEN** 2 条场景声明 valid；`product-blueprints/ecommerce.yaml` 的 `us-ec-search-filter`
  的 `links.changes` 含 `ecommerce-search-filter`
