> **2026-11-20 裁决：放弃。** 理由：facet 读面需真机实测，本轮裁决不动。
> 归档目的仅为清出在途清单，内容原样保留于 `changes/archive/`；若将来重启，从归档目录取回即可。

## Why

市场列表页看不出「这个包要接通几个外部系统」。客户必须点开详情才能看到 6.7 新增的那块
`需要连接的外部系统`，而列表是绝大多数人做取舍的地方。今天三个已上架的竖直 connector-pack
在「要不要连外部系统」上差异极大——`仓配分销 v3` 有 2 条**必需**绑定（`kingdee-cloud` /
`payments-merchant`），`餐饮连锁 v2` 与 `跨境电商 v2` 的绑定**全是 optional**（按
`mintableBindings()` 的 `!row.optional` 过滤，这类包结构上永远不会被铸 `deploy:` PAT）——
而列表页对这三者一视同仁地沉默。

## What Changes

- **列表读面**：`GET /api/packs` 的每条摘要新增两个计数——`connectorBindingCount`（声明了几条绑定）
  与 `connectorRequiredCount`（其中**非 optional** 的条数）。两者都走既有的「SQL 投影计数」约定
  （`skill_count` / `mcp_count` / `agent_count` 同款）：调用方的行没 SELECT 到就**整个键不出现**
  ——未知不等于 0。
- **卡片**：「可得信号」槽位（现有技能数 / 角色数 / 工具面数）增加一段 **外部系统 N**，
  只数非 optional 的绑定；`connectorRequiredCount` 为 0（或键缺席）时**不渲染该段**，
  与既有「未知信号省略该段、不显示 0」一致。全 optional 的包因此不会多出一个误导性的「外部系统 0」。
- **文案**：五语言各一条键（zh-CN / en / es / fr / ja）。
- **验证**：投影用例（有绑定 / 无声明 / 调用方没 SELECT 三种形状）＋ 卡片渲染用例（必需数显示、
  optional-only 不显示），后者复用现成的 esbuild + `react-dom/server` 渲染手法。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `pack-marketplace`：`市场卡片按五槽位呈现` —— 「可得信号」槽位从「技能数、角色数、工具面数」
  扩到含「需要接通的外部系统数（只数必需绑定）」，并明确 optional-only 不渲染该段。

## Impact

- `gateway/packs.js`：列表 SQL 增两列投影；`packSummary` 增两个字段（沿用 `...(version.x !== undefined …)`
  的既有一致性写法）。
- `web/src/**`：市场卡片组件的信号槽位与文案；`web/src/lib/packs-api.ts` 的类型。
- `web/src/locales/**`：五语言新键（`npm run check:locales` 必须过）。
- `scripts/test-*.mjs`：新增/扩展投影与渲染用例；不改数据库结构（纯读面投影，无迁移）。
- 不影响：详情页那块（6.7 已上产）、部署期铸造、中介、连接器侧任何行为。
