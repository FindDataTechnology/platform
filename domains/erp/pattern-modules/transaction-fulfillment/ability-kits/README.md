# erp / transaction-fulfillment / ability-kits

> 由领域范式构造器创建（pattern transaction-fulfillment@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（erp-ledger-core@1.0.0）

- 平台 Ability：`abilities/erp-ledger-core/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 宿主注入的账本上下文（期间、科目、凭证/事件查询参数）与写入提案（如 CRM/订单事件）；output = 科目余额、分录、事件、对账报告，以及写入提案/事件留痕与裁决结果；boundary = 复式账本纪律：写入只走提案或事件留痕，不直接改账；不跳过对账与审计，不伪造余额或分录。
- 语义引用：`packs/domain-mcp-erp/manifest.json` 通过 `abilityRefs: [{ "id": "erp-ledger-core", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
