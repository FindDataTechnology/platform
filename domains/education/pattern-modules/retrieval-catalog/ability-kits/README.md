# education / retrieval-catalog / ability-kits

> 由领域范式构造器创建（pattern retrieval-catalog@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（lesson-preparation@1.0.0）

- 平台 Ability：`abilities/lesson-preparation/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 课程主题/学段/课时约束、启材许可目录素材（含署名与许可层）；output = 带逐条素材署名与许可层的课纲、题目与量规、商用许可审计结论与互动课堂配置；boundary = 只使用启材许可目录中可商用/许可合规素材；不编造素材授权，不绕过许可审计；不替代教师最终教学判断。
- 语义引用：`packs/domain-mcp-education/manifest.json` 通过 `abilityRefs: [{ "id": "lesson-preparation", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
