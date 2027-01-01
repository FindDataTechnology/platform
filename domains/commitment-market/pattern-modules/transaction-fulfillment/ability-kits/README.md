# commitment-market / transaction-fulfillment / ability-kits

> 由领域范式构造器创建（pattern transaction-fulfillment@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（commitment-contract@1.0.0）

- 平台 Ability：`abilities/commitment-contract/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 岗位/角色原始条件、交付物与期限线索、验收判据与在险额（缺失项由宿主显式标注）；output = 可裁承诺契约草案：交付物、验收判据、期限、在险额与可复跑校验步骤；boundary = 不编造缺失的岗位条件、薪资或在险额；不代替双方签署与争议裁决；冲突或缺失条件必须显式标记由人确认。
- 语义引用：`packs/facet-commitment-market/manifest.json` 通过 `abilityRefs: [{ "id": "commitment-contract", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
