# yizuo-platform / surface-entry / ability-kits

> 由领域范式构造器创建（pattern surface-entry@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（base-workspace-assembly@1.0.0）

- 平台 Ability：`abilities/base-workspace-assembly/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 角色定义、可用 pack/专家/首屏模板、团队实例化参数与验收标准；output = 角色工作区装配结果（套装/专家/首屏）、智能体团队实例、工作面与运行记录、RBAC 裁决与用量结算核验；boundary = 不绕过 RBAC 权限裁决与用量结算；不伪造工作面或运行记录；不越权安装/修改他人工作区。
- 语义引用：`packs/facet-yizuo-platform/manifest.json` 通过 `abilityRefs: [{ "id": "base-workspace-assembly", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
