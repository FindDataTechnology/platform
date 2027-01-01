# law-workbench / analysis-workbench / ability-kits

> 由领域范式构造器创建（pattern analysis-workbench@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（matter-workspace@1.0.0）

- 平台 Ability：`abilities/matter-workspace/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 案件或合同材料、事项上下文、民事九步工作流输入与证据材料；output = 事实与请求梳理、合同审查意见、证据卡与可转要素化交付的工作底稿；boundary = 所有结论须标注证据与原法依据；不替代律师判断与出庭；不伪造法条、证据或司法结论；材料缺失时显式标注待补。
- 语义引用：`packs/domain-mcp-legal/manifest.json` 通过 `abilityRefs: [{ "id": "matter-workspace", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
