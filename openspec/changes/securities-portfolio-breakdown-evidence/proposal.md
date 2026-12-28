---
lane: fix
stories:
  - us-sec-portfolio-breakdown
---

# Change: securities-portfolio-breakdown-evidence

## Why

`product-blueprints/securities-trading.yaml` 的 `us-sec-portfolio-breakdown`（持仓按标的与策略双维度拆解）已由前序工作包（pkt-081，commit 2fed38a3fc）落地实现并随当前基线 `f5cf70fd8d` 进入工作树：

- `lib/securities-fill-receipt.js`：`PaperFillLedger` 的成交支持 `strategy` 归因（缺省 `default`，非法 `strategy` 具名 `INVALID_STRATEGY`，卖出只能消耗本策略持仓 `POSITION_OVERSELL`）；`portfolioBreakdown({ marks })` / `buildPortfolioBreakdown` 返回 `schema: securities-portfolio-breakdown/1` 的标的 × 策略双轴拆解（`by_symbol` / `by_strategy` / `cells` / `account` / `valuations`）；`portfolioCellEvidence(cellId, { marks })` / `buildPortfolioCellEvidence` 返回 `kind: cell_evidence` 的计算证据（该格成交明细、取价口径 `{ price, source, as_of, reference }` 与 `fills → cost_basis → valuation → unrealized_pnl → pnl` 五步算式）；`reconcilePortfolioBreakdown` 独立复算两轴各组之和 = 全部格之和 = 账户市值/总盈亏/未实现/已实现/手续费/成本，现金 + 市值 = 权益，权益 − 期初权益 = 总盈亏，并拒绝篡改（如 `STRATEGY_GROUP_MISMATCH`）；取价优先级为显式 `marks` → `markPriceProvider` → 该标的最近成交价（`source=last_fill_price`，`reference=order:<id>`），期初持仓无任何可解释价格时具名 `MISSING_MARK_PRICE`（不拿成本价冒充市价）。
- `server/routes/securities-fill-receipts.js`：`GET /api/securities-trading/paper/accounts/:accountId/breakdown`（双轴拆解 + 对账）与 `GET /api/securities-trading/paper/accounts/:accountId/breakdown/cells/:cellId`（拆解格计算证据）；未知账户 404 `ACCOUNT_NOT_FOUND`，未知格 404 `CELL_NOT_FOUND`，`INVALID_STRATEGY` 400，`MISSING_MARK_PRICE` 409。
- 测试与探针：`lib/securities-fill-receipt.test.mjs`（22 条，其中 5 条覆盖策略归因、双轴拆解、取价口径、格证据与对账篡改）、`server/routes/securities-fill-receipts.test.js`（7 条，含拆解 REST 与真实路由 harness）、`scripts/test-securities-trading-stories.mjs` 的 `us-sec-portfolio-breakdown.acc-sec-bd-1` 与 `.acc-sec-bd-2` 场景判据。

但当前基线里蓝图故事 `us-sec-portfolio-breakdown` 没有 `links.changes`，活跃区与归档区也没有承载它的 story-evidence change 与 `acceptance.yaml`（上一轮 pkt-054 提交的载体 change 未随基线落地），两条验收场景没有声明到任何可判的 change 上，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）持续把它列为 story gap，证据链无法闭合。

本 change 只做验收收口：对照验收场景核验当前行为、声明可复跑判据、建立 story-evidence change 并在蓝图故事登记 `links.changes`；不重复大规模实现，不改拆解实现与路由行为，不改故事正文与 `status: draft`（`verified` 由 Tide gate/verdict 按证据判定，不手改）。

## Stories

- `us-sec-portfolio-breakdown` — 作为研究员，我希望把持仓与盈亏按标的、按策略两条轴拆开看，每格带计算证据，以便归因不靠总账户一个数。

## What Changes

- 新增 `openspec/changes/securities-portfolio-breakdown-evidence/acceptance.yaml`：2 条 dotted 场景声明（`us-sec-portfolio-breakdown.acc-sec-bd-1` / `.acc-sec-bd-2`），以 `command-succeeds` 绑定到 `node scripts/test-securities-trading-stories.mjs --story us-sec-portfolio-breakdown --scenario <id>`（`expect: "pass"`）。
- 新增 `specs/securities-portfolio-breakdown-evidence/spec.md` 规格增量：锁住双轴拆解与对账自洽口径（两轴分组市值/盈亏与各组之和 = 账户总额、现金 + 市值 = 权益、权益 − 期初权益 = 总盈亏、对账拒绝篡改）、拆解格证据口径（成交明细逐笔含卖出成本扣除/已实现、取价口径与回退、五步算式、MISSING_MARK_PRICE 不冒充市价、未知格/账户 404）与「以可复跑探针与单测为证据、故事保持 `draft`」边界。
- 在 `product-blueprints/securities-trading.yaml`：为 `us-sec-portfolio-breakdown` 登记 `links.changes: [securities-portfolio-breakdown-evidence]`（`status: draft` 保持不变）；蓝图 `version: 11 → 12`、`updated: 2026-12-29`，追加 `history` v12。
- 新增 change 元数据与任务清单（`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`），并补全 `docs/tide/sprints/sprint-1798501511565/pkt-004-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。

## 判据口径（复用既有实现与探针，不新增产品行为）

- `acc-sec-bd-1`：Given 模拟账户 `pt-bd`（起始现金 100000，注入确定性标记价 600519 @ 15 / 007355 @ 7.5，`researcher_mark`，`2026-12-28T08:00:00Z`）经 `POST /api/securities-trading/paper/orders` 成交 5 笔跨 2 标的 × 3 策略的记录（600519 trend 买 100@10 fee5 + 卖 40@13 fee2.08；600519 mean-revert 买 50@12 fee3；007355 trend 买 200@5 fee2；007355 value 买 100@6 fee1.5）；When 请求 `GET /api/securities-trading/paper/accounts/pt-bd/breakdown`；Then 返回 `schema=securities-portfolio-breakdown/1` 与 4 个 `(symbol×strategy)` 格：`by_symbol` = 007355（300 股 / 市值 2250 / pnl 646.5）与 600519（110 股 / 市值 1650 / pnl 559.92），`by_strategy` = mean-revert（市值 750 / pnl 147）、trend（2400 / 910.92）、value（750 / 148.5）；两轴与格之和均等于账户 `market_value=3900` / `total_pnl=1206.42` / `unrealized_pnl=1100` / `realized_pnl=120` / `fees_total=13.58` / `cost_basis`，现金 97306.42 + 市值 3900 = 权益 101206.42，权益 − 期初 100000 = 1206.42，`reconciliation.ok=true` 且与账户摘要同源（摘要 equity = 拆解 `cost_equity`）；篡改 `by_strategy[0].market_value` 后 `reconcilePortfolioBreakdown` 具名报 `STRATEGY_GROUP_MISMATCH`。
- `acc-sec-bd-2`：Given 同一账户的拆解格 `600519::trend`（`evidence_path` 指向 `/api/securities-trading/paper/accounts/pt-bd/breakdown/cells/600519%3A%3Atrend`）；When 展开该格计算证据；Then 返回 `kind=cell_evidence`、`cell` 与拆解格逐字段一致，`fills` 逐笔展示 `bd-1 BUY 100@10 fee5 notional 1000 cash_delta -1005` 与 `bd-4 SELL 40@13 fee2.08 notional 520 cash_delta +517.92`（`cost_removed=400`、`realized_pnl=120`），取价口径 `{ symbol: 600519, price: 15, source: researcher_mark, as_of: 2026-12-28T08:00:00Z, reference: null }`，五步算式 `fills → cost_basis → valuation → unrealized_pnl → pnl` 给出 `market_value=900`、`unrealized_pnl=300`、`pnl=412.92`；无 provider 账户回退 `last_fill_price` 13 @ `2026-12-23T01:00:00Z`（`reference=order:bd-4`）；未知格 404 `CELL_NOT_FOUND`、未知账户 404 `ACCOUNT_NOT_FOUND`、期初无价 409 `MISSING_MARK_PRICE`、非法 strategy 400 `INVALID_STRATEGY`。

## Non-goals

- 不改 `lib/securities-fill-receipt.js`、`server/routes/securities-fill-receipts.js`、`server.js` 的运行时实现（本次只补证据载体与关系登记）；
- 不改 `product-blueprints/securities-trading.yaml` 的故事正文、acceptance 文本与 `status: draft`，不改历史归档或台账来制造完成；
- 不改 `scripts/test-securities-trading-stories.mjs` 的既有判据逻辑（`acc-sec-bd-1` / `acc-sec-bd-2` 已存在且实跑通过）；
- 不触碰 `lib/rbac-host-routes.js`、`rbac/services/facet-host.json` 等并行包常改的宿主路由生成文件。

## Impact

- 文档/规格：`openspec/changes/securities-portfolio-breakdown-evidence/*`、`product-blueprints/securities-trading.yaml`（links + version 12 + history v12）、`docs/tide/sprints/sprint-1798501511565/pkt-004-change-summary/instance.json`。
- 代码：无新增/修改运行时代码；验证复用既有 `lib/securities-fill-receipt.test.mjs`（22 条，其中 5 条拆解相关）、`server/routes/securities-fill-receipts.test.js`（7 条，其中 1 条拆解 REST）与 `scripts/test-securities-trading-stories.mjs`（`us-sec-portfolio-breakdown.acc-sec-bd-1|acc-sec-bd-2`）。
- 无新增运行时依赖。