# marketing / analysis-workbench / ability-kits

> 由领域范式构造器创建（pattern analysis-workbench@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（marketing-signal-watch@1.0.0）

- 平台 Ability：`abilities/marketing-signal-watch/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 实体/时间窗与营销信号查询参数（signals_recent / signals_by_entity）；output = 近期与按实体聚合的营销信号，逐条保留 provenance 与时间戳；boundary = 只读信号观察；不创建线索或战役，不写回营销系统；不编造来源、时间或信号强度。
- 语义引用：`packs/facet-marketing/manifest.json` 通过 `abilityRefs: [{ "id": "marketing-signal-watch", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
