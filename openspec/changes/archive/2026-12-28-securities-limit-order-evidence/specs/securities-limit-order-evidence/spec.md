# securities-limit-order-evidence Specification

## Purpose

锁定 `us-sec-limit-order` 故事的场景判据与双侧登记：确定性行情驱动限价单 `PENDING`/`PARTIAL`/`FILLED`/`CANCELLED` 四态与未达价资金占用（acc-sec-limit-1）；改单返回旧/新状态对照、撤单释放冻结并留 `CANCEL` 流水（acc-sec-limit-2）；未知订单号撤单/改单具名 `ORDER_NOT_FOUND` 不静默成功（acc-sec-limit-3）。

## ADDED Requirements

### Requirement: us-sec-limit-order 的验收以限价单账本、确定性行情撮合与错单具名拒绝为证据源

securities-trading 蓝图的 `us-sec-limit-order` SHALL 以 `lib/securities-limit-order.js`（`PaperLimitOrderLedger` / `DeterministicQuoteFeed`）、`server/routes/securities-limit-orders.js` 的 REST 面（含真实 loopback HTTP）以及 `scripts/test-securities-trading-stories.mjs` 三条场景判据为验收对象；未达价成交、资金占用漂移、改单缺旧/新对照、撤单未释放或未记账、未知订单号静默成功时 MUST 具名报红。

#### Scenario: 限价单状态机（待成交/部分/全部/已撤）与未达价资金占用

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-limit-order --scenario acc-sec-limit-1`
- **THEN** 退出 0：确定性行情 10.5→10.4→9.4×40→9.3 驱动买限价 9.5×100（fee 5）依次得到 `PENDING`/待成交（冻结 955、可用 99045、无持仓无成交，行情 10.4 未达价不成交且冻结保持）→ `PARTIAL`/部分成交 40@9.4（fee 2，冻结 573，现金 99622，持仓 40@9.4）→ `FILLED`/全部成交（均价 9.34，现金 99061，fee 5 对账通过）；另一挂单撤单得 `CANCELLED`/已撤并释放 91，四种状态标签齐全，同一输入重放两个账本成交/订单/流水逐字段一致

#### Scenario: 改单返回旧/新状态对照，撤单释放冻结资金并记账

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-limit-order --scenario acc-sec-limit-2`
- **THEN** 退出 0：待成交限价单 9.5×100（冻结 955）改价改量到 9.8×120 返回 `previous{status PENDING, price 9.5, quantity 100, reserved_cash 955}` 与 `order{status PENDING, price 9.8, quantity 120, reserved_cash 1181, notional 1176}`，只改价 9.9 后冻结 1193；撤单返回 `CANCELLED`/已撤与 `released.cash=1193`，摘要 `reserved_cash=0`、`available_cash=100000`、`cash_balance=100000`；流水 `PLACE→AMEND(+226)→AMEND(+12)→CANCEL(-1193)` 时间戳顺序完整且 `CANCEL` 条目含 `released_cash`；终态再改/再撤 409 `ORDER_NOT_OPEN` 且不追加流水

#### Scenario: 不存在的订单号撤单/改单明确报订单不存在

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-limit-order --scenario acc-sec-limit-3`
- **THEN** 退出 0：未知订单号 `ghost-cancel`/`ghost-amend` 的撤单/改单 REST 返回 404、`ok=false`、`error.code=ORDER_NOT_FOUND` 且 message 含「订单不存在」与订单号；账本 `cancelOrder`/`amendOrder` 抛 `LimitOrderError(ORDER_NOT_FOUND)`（空订单号同）；查询未知订单 404 `ORDER_NOT_FOUND`；拒绝前后账户摘要/订单列表/流水逐字节相同，背景挂单保持 `PENDING` 与冻结 955

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-limit-order-evidence`
- **THEN** 3 条 dotted 场景声明 valid；`product-blueprints/securities-trading.yaml` 的 `us-sec-limit-order` 的 `links.changes` 含 `securities-limit-order-evidence`，且 status 仍为 draft