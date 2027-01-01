# securities-trading / transaction-fulfillment / ability-kits

> 由领域范式构造器创建（pattern transaction-fulfillment@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（paper-trading-conversation@1.0.0）

- 平台 Ability：`abilities/paper-trading-conversation/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 调用者本人模拟盘账户上下文与对话式操作参数（查询账户/持仓、下单、撤单）；output = 模拟盘账户与持仓、下单/撤单结果及模拟盘无真实资金说明；boundary = 只操作调用者本人模拟盘账户；模拟盘无真实资金，不连接实盘、不代客理财、不承诺收益；越权或账户不存在时拒绝。
- 语义引用：`packs/wire-securities-trading/manifest.json` 通过 `abilityRefs: [{ "id": "paper-trading-conversation", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
