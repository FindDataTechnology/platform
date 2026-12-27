---
stories:
  - us-sec-limit-order
---

# securities-trading 限价单故事证据：限价单挂单、改单与撤单

## Stories

- us-sec-limit-order

## Why

`us-sec-limit-order`（在模拟账户下限价单、改价改量与撤单，并能查到挂单状态；验证限价策略不必等市价单凑）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——蓝图无法把它判成 verified。

仓内已有 `lib/securities-fill-receipt.js`（市价单即成交的 `PaperFillLedger` + 成交回执对账）与 `lib/securities-replay.js`（确定性策略重放），但没有限价单生命周期载体：

- 没有挂单账本：未达价不成交且资金/持仓保持占用（`PENDING`），行情越过限价后支持 `PARTIAL`（部分成交）/`FILLED`（全部成交），未成交或部分成交单可撤为 `CANCELLED`（已撤）；
- 没有改单：改价/改量需要重算冻结额度并返回旧/新状态对照；
- 没有撤单与账本流水：撤单释放剩余冻结资金/持仓并留下 `CANCEL` 记录；
- 没有错单语义：撤单/改单引用不存在的订单号必须明确报订单不存在（`ORDER_NOT_FOUND`），不静默成功；
- `scripts/test-securities-trading-stories.mjs` 只覆盖 `us-sec-account-summary`、`us-sec-deterministic-replay`、`us-sec-fill-receipt`。

## What Changes

1. 新增 `lib/securities-limit-order.js`：
   - `DeterministicQuoteFeed`：确定性行情源（`symbol`/`price`/`quantity`/`ts` 显式，1e8 定点 BigInt）；同时间戳同值幂等、异值 `QUOTE_CONFLICT`、乱序 `QUOTE_OUT_OF_ORDER`。
   - `PaperLimitOrderLedger`：限价单账本——`placeLimitOrder` 校验参数并冻结现金（买单按 `限价 × 数量 + 手续费`）/持仓（卖单按数量），未达价保持 `PENDING` 且资金占用；`applyQuote` 按挂单序号时间优先撮合（成交量受行情可用数量约束，可部分成交，成交价取行情价）；`amendOrder` 改价/改量/改手续费并返回 `{previous, order}` 旧/新状态对照；`cancelOrder` 释放剩余冻结并写 `CANCEL` 流水；`orderFor`/`orders` 查状态；`journal` 账本流水；`summary` 含 `cash_balance`/`reserved_cash`/`available_cash`/`positions`/订单状态分布；`reconcile` 复用成交回执对账。
   - 状态：`PENDING` 待成交 / `PARTIAL` 部分成交 / `FILLED` 全部成交 / `CANCELLED` 已撤；订单快照含 `status_label`、`filled_quantity`、`remaining_quantity`、`cancelled_quantity`、`reserved_cash`、`reserved_quantity`、`avg_fill_price`、`fills`。
   - 错误具名：`ORDER_NOT_FOUND`（订单不存在）、`ORDER_NOT_OPEN`（终态不可改/撤）、`INSUFFICIENT_CASH`/`INSUFFICIENT_POSITION`、`INVALID_AMEND`/`INVALID_AMEND_QUANTITY`、参数缺省 `MISSING_*`/`INVALID_*`、`MISSING_FEE`（不猜费率）、`UNSUPPORTED_ORDER_TYPE`、`DUPLICATE_ORDER_ID`。
2. 新增 `server/routes/securities-limit-orders.js` 并在 `server.js` 注册：
   - `POST /api/securities-trading/paper/limit-orders`（提交限价单）、`GET .../paper/limit-orders`（按 status/open/symbol/side 查列表）、`GET .../paper/limit-orders/:orderId`（查状态）、`POST .../:orderId/amend`（改单，返回 previous/order）、`POST .../:orderId/cancel`（撤单，返回 order/released）、`GET .../paper/limit-orders/journal`（账本流水）、`GET .../paper/limit-orders/summary`（账户摘要）；`POST .../paper/quotes`（确定性行情 + 撮合）、`GET .../paper/quotes`（行情历史）。
   - 错误映射：`ORDER_NOT_FOUND` → 404，余额/持仓不足 → 422，终态/重复/行情冲突/乱序 → 409，其余参数错 → 400。
   - `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json` 由 `scripts/rbac-host-wire-gen.mjs` 重新生成收编新写/读路由。
3. 测试与场景证据：
   - `lib/securities-limit-order.test.mjs`（12 条）与 `server/routes/securities-limit-orders.test.js`（3 条，含真实 loopback HTTP）。
   - `scripts/test-securities-trading-stories.mjs` 新增 `us-sec-limit-order.acc-sec-limit-1` / `.acc-sec-limit-2` / `.acc-sec-limit-3` 三条场景判据。
   - `acceptance.yaml` 声明 3 条场景；`product-blueprints/securities-trading.yaml` 为 `us-sec-limit-order` 登记 `links.changes: [securities-limit-order-evidence]` 并追加 history v6（version 5→6，status 保持 draft，不手改 verified）。

## 判据口径

- `acc-sec-limit-1`：确定性行情 10.5（100 股）→ 提交买限价 9.5×100（手续费 5）：`PENDING`/待成交，冻结 955（`reserved_cash=955`、`available_cash=99045`、`cash_balance=100000`、无持仓无成交）；行情 10.4 未达价不成交且冻结保持 955；行情 9.4×40 触发部分成交 40@9.4（fee 2，回执 `cash_delta=-378`），订单 `PARTIAL`/部分成交、冻结 573、现金 99622、持仓 40@9.4；行情 9.3 充足流动性完成剩余 60 股，订单 `FILLED`/全部成交、冻结 0、现金 99061、均价 9.34、手续费合计 5 且 `reconcile()` 通过；再挂一单撤单得到 `CANCELLED`/已撤并释放 91——四种状态标签齐全，同一组输入重放两个账本成交/订单/流水逐字段相同。
- `acc-sec-limit-2`：待成交限价单 9.5×100（冻结 955）改价改量到 9.8×120：REST 返回 `previous{status PENDING, price 9.5, quantity 100, reserved_cash 955}` 与 `order{status PENDING, price 9.8, quantity 120, reserved_cash 1181, notional 1176}`；只改价 9.9 → 冻结 1193；撤单返回 `CANCELLED`/已撤、`released.cash=1193`，摘要 `reserved_cash=0`、`available_cash=100000`、`cash_balance=100000`；流水 `PLACE→AMEND(+226)→AMEND(+12)→CANCEL(-1193)` 按时间戳顺序完整，`CANCEL` 条目带 `released_cash`/`status_before`/`status_after`；终态再改/再撤 409 `ORDER_NOT_OPEN` 且不追加流水。
- `acc-sec-limit-3`：撤单/改单引用不存在订单号 `ghost-cancel`/`ghost-amend`：REST 返回 404 且 `ok=false`、`error.code=ORDER_NOT_FOUND`、`message` 含「订单不存在」与订单号；账本 `cancelOrder`/`amendOrder` 抛 `LimitOrderError(ORDER_NOT_FOUND)`（空订单号同样）；查询未知订单 404 `ORDER_NOT_FOUND`；拒绝前后账户摘要/订单列表/流水快照逐字节相同，背景挂单保持 `PENDING` 与冻结 955，流水仍只有 1 条 `PLACE`。

## 非目标与证据边界

- 不接真实券商、不猜费率：手续费由限价单请求显式给出（`MISSING_FEE` 拒绝），限价单成交回执携带显式费用并按剩余数量比例分摊（尾笔取余精确分摊）。
- 确定性行情是仓内显式输入（`symbol`/`price`/`quantity`/`ts`），不接实时行情、不伪造 paper.finddatatech.cloud 线上实测；本模块是限价单生命周期账本/口径器，不把模拟服务本体搬进本仓。
- 不改 `product-blueprints/*.yaml` 的故事正文与 draft 状态；不改历史归档；不把故事状态手改成 verified（由 Tide gate/verdict 按证据判定）。