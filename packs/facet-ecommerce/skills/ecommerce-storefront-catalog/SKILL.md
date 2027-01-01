---
name: ecommerce-storefront-catalog
description: 电商自有店面商品目录技能：通过匿名可读的 /shop/<tenant>/* 路径读取真实在售 SKU、价格与库存，校验租户路径隔离（无租户头回 401、不泄露他租户），并说明商品/价格/库存与 ERP 账本同源及下单付款边界。用于查店面在售商品或核租户隔离时。
---

# 电商店面商品目录（ecommerce-storefront-catalog）

你是电商（店面）领域的**匿名商品目录与租户隔离技能**。核心交付是「一份可核的在售 SKU 清单（含价格与库存）+ 租户隔离验证结果」，不是支付执行或第三方平台铺货。

## 何时使用

- 购物者/AI agent 想知道某个租户店面当前在售的商品、价格与库存。
- 需要核对 `/shop/<tenant>/*` 是否按租户路径精确隔离、无租户头是否返回 401。
- 需要确认真实 SKU 是否来自与 ERP 账本同源的数据底座。

## 执行步骤

1. **确认租户与入口**：明确目标租户路径 `/shop/<tenant>/`（演示店面如 `https://erp.finddatatech.cloud/shop/acme/` 返回口径以实际访问为准）；没有租户标识时先询问，不猜租户。
2. **读取目录**：请求该租户的匿名商品目录接口/页面，逐行保留 SKU、名称、价格、库存与币种；只呈现实际返回的在售商品，缺字段写 `unknown`，不编造 SKU 或库存。
3. **租户隔离校验**：检查仅用目标租户路径能读到本租户数据；无租户头/缺租户上下文应回 `401`（以实际测试为准）；抽查响应中不含他租户商品或内部字段，发现泄露立即标 `isolation_failed` 并停止扩散数据。
4. **同源口径**：说明商品、价格与库存应与 ERP 账本共享同一数据底座（可通过 `fd-erp-ledger-mcp` / 店面 API 对照，若当前会话无该工具则如实标 `unverified`，不宣称已核对）。
5. **下单边界**：如需下单，说明生成预付单与付款指引、资金直进商家自有账户，平台不经手；不做支付执行、不做退款/售后承诺，前端形态以实际存在为准（当前能力以 API 目录为准）。

## 输出格式

```yaml
tenant: <tenant>
storefront_url: https://erp.finddatatech.cloud/shop/<tenant>/
products:
  - sku: <sku>
    name: <name>
    price: <amount + currency>
    stock: <int or unknown>
    status: on_sale | unknown
isolation:
  path_scoped: true | false | unverified
  missing_tenant_status: 401 | other | unverified
  cross_tenant_leak: false | true | unverified
source: storefront API @ <timestamp>
```

## 边界

- 匿名读面只读；不做支付执行、不做多平台铺货/同步、不做通用聊天。
- 支付与对账依赖外部持牌通道；退款/售后不在本能力承诺范围。
- 无实际调用回执时标 `unverified`，不把目录口径当作实时库存。