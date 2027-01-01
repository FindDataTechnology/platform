# gov-politics / retrieval-catalog / ability-kits

> 由领域范式构造器创建（pattern retrieval-catalog@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（policy-transmission-analysis@1.0.0）

- 平台 Ability：`abilities/policy-transmission-analysis/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 政策信号源、政策文本/要点、区域或实体范围与跟踪时间窗；output = 有来源的政策信号识别、要点映射、区域/实体传导测算与持续跟踪工作底稿；boundary = 所有结论必须带来源与时间；不编造政策条款或传导数据，不把分析结论冒充投资/合规建议；跟踪更新须保留来源链。
- 语义引用：`packs/wire-gov-politics/manifest.json` 通过 `abilityRefs: [{ "id": "policy-transmission-analysis", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
