# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `securities-trading`（证券交易（模拟盘/量化） · 柏讯 Wire）｜ 项目 `wire-securities-trading` ｜ canonical domain `securities-trading`
> 产品蓝图 `sources/product-blueprints/securities-trading.yaml`（v5, 2026-12-27）｜ 目录快照 `sources/domains.json#securities-trading`（2026-12-26T21:35:20+00:00）

## 一句话定位
**证券交易 · 模拟盘与量化**：在回测与真实券商之间留一个能安全折腾的模拟盘：注册即得隔离账户， 市价单按真实成交价撮合成交，账户摘要/持仓/成交随时可查， 52 个带计算证据的确定性量化工具供口径复核，试完一键复位。

- 目录定位：模拟盘下单即成交，量化计算口径可查
- 差异化：唯一同时提供可注册的模拟盘（真实成交价）与 52 个带计算证据的确定性量化工具。

## 为什么做（Problem）
交易与量化链路要么只能看回测，要么要接真实券商；想验证「下单→成交→持仓」和「指标计算口径」是否一致，缺一个可安全折腾的环境（web/public/domains.json:1445-1446）。这条线今天已登记在 web/public/domains.json:1424-1724：入口 paper.finddatatech.cloud（:1433-1438，公开访问 :1439），MCP 面挂 fd-paper-trading 与 fd-quant（:1500-1507，market-catalog.json:233-241、:249-257 已注册），demo 真实回执 account{USD cash 69884.1600, equity 100000.0000} + positions{007355 ×7904 @3.81020243} + last_fill{BUY 7894 @3.81000000, ts 2026-10-26T07:04:06Z}（:1595-1602）。但这些只是登记面与读取回执，没有一份产品蓝图回答「为什么造、给谁、做成什么样、明确不做什么」，也没有可逐条判的验收场景——正是本蓝图要补的缺口。

- 目录口径：交易与量化链路要么只能看回测，要么要接真实券商；想验证「下单→成交→持仓」和「指标计算口径」是否一致，缺一个可安全折腾的环境。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 模拟盘交易者 | 下市价单、看成交与持仓、随时复位重来，不占真实资金 |
| 量化开发者 | 拿到带计算证据的确定性量化结果，能复核指标口径 |
| 模拟交易套件维护者 | 把演示账户、账户隔离与复位路径保持在可用状态 |

- 适合：想验证下单→成交→持仓链路的团队；要可复核量化计算口径的开发者
- 不适合：需要真实券商交易或实盘资金的团队；依赖实时行情做高频决策的团队

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 注册即得模拟账户，账户摘要/持仓/最近成交可读且返回机读字段：account{currency USD, cash_balance 69884.1600, equity 100000.0000, open_positions 1}、positions[{symbol 007355, quantity 7904, avg_price 3.81020243}]、last_fill{symbol 007355, side BUY, quantity 7894, price 3.81000000, ts 2026-10-26T07:04:06Z}（web/public/domains.json:1601-1602，pt-trial 实测 2026-11-30，demo.sample 为真实回执）
- **O2** 目标——市价单进入撮合并返回成交与成交价（下单→成交→持仓链路）；今天只有 solve 文案（web/public/domains.json:1562-1565：市价单返回 FILLED 与成交价，pt-trial 实测 2026-11-30），仓内没有独立的订单回执，不进入「已核实」
- **O3** 目标——确定性量化工具返回带计算证据的结果（evidence 字段含计算步骤与参数）；今天只有 solve 文案（web/public/domains.json:1572-1575，fd-quant 52 工具每次调用返回 evidence 字段，virtual/quant MCP 实测），且工具计数 domains.json:1508（52）与 market-catalog.json:253（58 commercial tools）冲突，无单工具带日期回执，不进入「已核实」

### 目录口径

- 注册即得模拟账户，市价单真实成交并返回成交价
- 52 个确定性量化工具可调，结果带计算证据
- 持仓与账户摘要随时可查，试完可复位

## 边界（Out of scope）

- 当前没有实时行情，下单会返回 no_quote；只读账户/持仓/成交可用
- 不接真实券商、不动真实资金
- 量化结果不构成投资建议
- 不接真实券商、不动真实资金：domains.json:1517-1518 明标「不接真实券商、不动真实资金」
- 不提供实时行情：当前没有实时行情，下单会返回 no_quote，只读账户/持仓/成交可用（web/public/domains.json:1511-1512）
- 不把量化结果当作投资建议：domains.json:1520-1521 明标

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `securities-trading` · 柏讯 Wire（`wire`） |
| 可见性 / 状态 / 访问 | public / surface-only / public |
| 入口 | 模拟盘交易（web · https://paper.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v5 / 2026-12-27（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 3 / 3 / 11 |
| 目录能力面 / included | faces 3（facet_pack、gateway_mcp、product） · packs 1 / MCP 2 / tools 52 |
| 目录 solves 证据 | 3 条（stale 0 条） |
| status.last_verified | 2026-11-30 |
| demo 输入 | 有 prompt |

**关键假设**：本素材包冻结 `sources/domains.json`（快照）与产品蓝图快照，用于人机同读的规划与验收依据；线上实时状态、凭据与入口可用性以源服务实测为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/wire-securities-trading/06-golden-samples/verify-golden.py
node render-views.mjs packs/wire-securities-trading
node build-review.mjs packs/wire-securities-trading
node check-pack.mjs packs/wire-securities-trading
```

来源：`sources/domains.json#securities-trading` · `sources/product-blueprints/securities-trading.yaml`（v5）· sha256 见 `06-golden-samples/source-index.json`。
