# facet / surface-entry / ability-kits

> 由领域范式构造器创建（pattern surface-entry@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（market-supply@1.0.0）

- 平台 Ability：`abilities/market-supply/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 需求描述、目标 harness、待安装/发布的 pack 与版本/权限信息；output = 候选 pack 推荐与权限/安装路径说明、安装结果、经确认门后的市场发布校验与发布回执；boundary = 不绕过市场校验、权限门与用户确认门；不伪造安装或发布回执；不直接修改他人 pack 或权限策略。
- 语义引用：`packs/facet-guide/manifest.json` 通过 `abilityRefs: [{ "id": "market-supply", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
