# data-ontology / analysis-workbench / ability-kits

> 由领域范式构造器创建（pattern analysis-workbench@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（ontology-entity-query@1.0.0）

- 平台 Ability：`abilities/ontology-entity-query/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 宿主注入的 data-ontology 查询上下文（entity external_key/kind/tier、keys 等）；output = 实体声明（external_key、kind、tier、keys、display_columns）与 silver/gold 质量门判定结果；boundary = 只读实体声明与质量门判断；gold 单元必须有人工签名，不把未签名或低质量单元冒充可代表 actor 执行；不写回本体数据。
- 语义引用：`packs/facet-data-ontology/manifest.json` 通过 `abilityRefs: [{ "id": "ontology-entity-query", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
