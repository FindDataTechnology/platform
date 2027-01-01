# investment-research / analysis-workbench / ability-kits

> 由领域范式构造器创建（pattern analysis-workbench@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（industry-chain-analysis@1.0.0）

- 平台 Ability：`abilities/industry-chain-analysis/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 行业/产业链范围、时间窗、上市公司与行情/财务数据查询参数；output = 行业景气与产业链映射、传导验证、受益标的、景气跟踪，以及公司业务构成/财务指标/财报阅读结论；boundary = 只使用已授权的行情与财务数据白名单；不编造行情、财务或产业链关系；不构成投资建议，不替代持牌研究工作。
- 语义引用：`packs/domain-mcp-investment/manifest.json` 通过 `abilityRefs: [{ "id": "industry-chain-analysis", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
