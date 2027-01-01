# ecommerce / transaction-fulfillment / ability-kits

> 由领域范式构造器创建（pattern transaction-fulfillment@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（ecommerce-storefront-catalog@1.0.0）

- 平台 Ability：`abilities/ecommerce-storefront-catalog/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 租户标识（路径 /shop/<tenant>/*）、匿名店面目录查询参数（SKU/分页等）；output = 匿名在售 SKU、价格与库存列表，以及租户隔离校验结果（无租户头 401、无跨租户泄漏）；boundary = 只读匿名店面目录；不跨租户访问、不泄露他租户数据；下单/付款与 ERP 账本写入不在本能力内，价格与库存与 ERP 账本同源但不替代交易裁决。
- 语义引用：`packs/facet-ecommerce/manifest.json` 通过 `abilityRefs: [{ "id": "ecommerce-storefront-catalog", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
