# Delta for securities-portfolio-breakdown-evidence

## Purpose

锁定 securities-trading 故事 `us-sec-portfolio-breakdown`（持仓按标的与策略双维度拆解）的两条验收场景口径与可复跑证据边界：以既有 `lib/securities-fill-receipt.js` 的双轴拆解实现（`PaperFillLedger.portfolioBreakdown` / `portfolioCellEvidence`、`buildPortfolioBreakdown` / `buildPortfolioCellEvidence` / `reconcilePortfolioBreakdown`）与 `server/routes/securities-fill-receipts.js` 的 REST 面，对带 `strategy` 归因的模拟账户成交按标的轴与策略轴分组，返回持仓市值、盈亏、对账结论与逐格计算证据；用 `scripts/test-securities-trading-stories.mjs` 的 `acc-sec-bd-1` / `acc-sec-bd-2` 产出真实读数，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 持仓按标的与策略双轴拆解，两轴各组之和等于账户总额（对账自洽）

持仓拆解 SHALL 接受带 `strategy` 归因的成交（缺省 `default`，非法 `INVALID_STRATEGY` 400，跨策略卖出 `POSITION_OVERSELL`），返回 `schema=securities-portfolio-breakdown/1` 的 `account`、`cells`、`by_symbol`、`by_strategy`、`valuations` 与 `reconciliation`；单元格按 `(symbol × strategy)` 聚合市值、未实现/已实现盈亏、手续费、成本与 `evidence_path`（金额为定点小数字符串）；两轴每组之和 MUST 等于全部格之和且等于账户同口径总额，`cash_balance + market_value = equity` 且 `equity − starting_equity = total_pnl`；篡改任一组 MUST 被 `reconcilePortfolioBreakdown` 具名拒绝。

#### Scenario: 跨标的、跨策略成交请求持仓拆解，两轴分组与账户总额对账自洽（acc-sec-bd-1）

- **GIVEN** 模拟账户 `pt-bd`（起始现金 100000，注入确定性标记价 600519 @ 15 / 007355 @ 7.5，`source=researcher_mark`，`as_of=2026-12-28T08:00:00Z`）经 `POST /api/securities-trading/paper/orders` 成交 5 笔跨 2 标的 × 3 策略的记录：`bd-1` 600519 BUY 100@10 fee5 `trend`、`bd-2` 600519 BUY 50@12 fee3 `mean-revert`、`bd-3` 007355 BUY 200@5 fee2 `trend`、`bd-4` 600519 SELL 40@13 fee2.08 `trend`、`bd-5` 007355 BUY 100@6 fee1.5 `value`
- **WHEN** 请求 `GET /api/securities-trading/paper/accounts/pt-bd/breakdown`
- **THEN** 退出 0：`schema=securities-portfolio-breakdown/1`、`account_id=pt-bd`、共 4 个 `(symbol×strategy)` 格（`007355::trend` 200 股/成本 1000/市值 1500/未实现 500/已实现 0/手续费 2/pnl 498；`007355::value` 100 股/600/750/150/0/1.5/148.5；`600519::mean-revert` 50 股/600/750/150/0/3/147；`600519::trend` 60 股/600/900/300/120/7.08/412.92）；`by_symbol` 为 007355（300 股/市值 2250/未实现 650/已实现 0/手续费 3.5/pnl 646.5/2 格）与 600519（110 股/1650/450/120/10.08/559.92/2 格），`by_strategy` 为 mean-revert（50 股/750/150/0/3/147/1 格）、trend（260 股/2400/800/120/9.08/910.92/2 格）、value（100 股/750/150/0/1.5/148.5/1 格）；两轴与格之和均等于账户 `market_value=3900`、`total_pnl=1206.42`、`unrealized_pnl=1100`、`realized_pnl=120`、`fees_total=13.58`、`cost_basis=2800`；现金 `97306.42` + 市值 `3900` = 权益 `101206.42`，权益 − 期初 `100000` = 总盈亏 `1206.42`；`reconciliation.ok=true` 且 `errors=[]`；与只读账户摘要同源（摘要 `account.equity` = 拆解 `account.cost_equity`，摘要持仓 `007355 300 / 600519 110` 与按标的轴一致）；篡改 `by_strategy[0].market_value=9999` 后 `reconcilePortfolioBreakdown` 返回 `ok=false` 并具名 `STRATEGY_GROUP_MISMATCH`

### Requirement: 拆解格计算证据展示成交明细、取价口径与分步算式

拆解格 MUST 经 `evidence_path`（`GET .../breakdown/cells/:cellId`）提供 `kind=cell_evidence` 证据，`cell` 与拆解格逐字段一致；`fills` MUST 逐笔给出该格成交明细（卖出带 `cost_removed`/`realized_pnl`）；`valuation` MUST 给出 `{ symbol, price, source, as_of, reference }`，取价优先级 MUST 为 `marks` → `markPriceProvider` → 最近成交价（`last_fill_price`，`reference=order:<id>`），无价 MUST `MISSING_MARK_PRICE` 409；`calculation` MUST 给出五步 `steps`（`fills`→`cost_basis`→`valuation`→`unrealized_pnl`→`pnl`）；未知格/账户 404 `CELL_NOT_FOUND`/`ACCOUNT_NOT_FOUND`。

#### Scenario: 展开任一格计算证据，展示该格成交明细与取价口径（acc-sec-bd-2）

- **GIVEN** 同一账户 `pt-bd` 的拆解格 `600519::trend`（`evidence_path=/api/securities-trading/paper/accounts/pt-bd/breakdown/cells/600519%3A%3Atrend`）
- **WHEN** 经 `GET /api/securities-trading/paper/accounts/pt-bd/breakdown/cells/600519%3A%3Atrend` 展开该格计算证据
- **THEN** 退出 0：`kind=cell_evidence`、`cell` 与拆解格逐字段一致；`fills` 仅含该格 2 笔成交——`bd-1 BUY 100@10 fee5 notional 1000 cash_delta -1005 cost_removed=null realized_pnl=null` 与 `bd-4 SELL 40@13 fee2.08 notional 520 cash_delta 517.92 cost_removed=400 realized_pnl=120`；`valuation={ symbol: 600519, price: 15, source: researcher_mark, as_of: 2026-12-28T08:00:00Z, reference: null }`；五步算式 `steps` 依次为 `fills`（`buy_notional=1000`/`sell_notional=520`/`buy_fees=5`/`sell_fees=2.08`/`fees_total=7.08`）、`cost_basis`（`quantity=60`/`cost_basis=600`/`avg_cost=10`/`realized_pnl=120`，`cost_removed_total=400`）、`valuation`（`mark_price=15`/`source=researcher_mark`/`market_value=900`）、`unrealized_pnl`（`300`）、`pnl`（`412.92`）；无 provider 账户回退 `last_fill_price` 13 @ `2026-12-23T01:00:00Z`（`reference=order:bd-4`）且回退口径同时出现在 `valuation` 与算式 `valuation` 步骤；未知格 `600519::nope` 404 `CELL_NOT_FOUND`，未知账户 `other` 404 `ACCOUNT_NOT_FOUND`，期初无价 409 `MISSING_MARK_PRICE`，非法 `strategy` 400 `INVALID_STRATEGY`

### Requirement: 故事场景判据以可复跑探针与单测为证据，不手改故事状态

`us-sec-portfolio-breakdown` 的两条场景判据 SHALL 由 `node scripts/test-securities-trading-stories.mjs --story us-sec-portfolio-breakdown --scenario acc-sec-bd-1|acc-sec-bd-2` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；`lib/securities-fill-receipt.test.mjs` 与 `server/routes/securities-fill-receipts.test.js` 单测/路由测试（含真实路由 harness）MUST 保持通过。故事 `status` MUST 保持 `draft`，不得手改 `verified`（由 Tide gate/verdict 按场景证据判定）。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-portfolio-breakdown-evidence` 并检视 `product-blueprints/securities-trading.yaml`
- **THEN** 2 条 dotted 场景声明 valid；`us-sec-portfolio-breakdown` 的 `links.changes` 含 `securities-portfolio-breakdown-evidence`；故事 `status` 仍为 `draft`（不手改 `verified`）
