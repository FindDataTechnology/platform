---
stories:
  - us-sec-fill-receipt
---

# securities-trading 成交回执故事证据：成交回执机读可对账

## Stories

- us-sec-fill-receipt

## Why

`us-sec-fill-receipt`（每笔成交返回机读回执：订单 id、成交价、数量、时间、手续费；账户摘要与成交回执能逐笔对上）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——蓝图无法把它判成 verified。

仓内已有读面缺口：

- `lib/board-adapters.js` 的 `PaperTradingBoardAdapter` 真读 `/api/v1/accounts/{id}/fills` 并归一 `quantity`/`price`/`ts`，但 `order_id` 只用于拼 `href`、`fee` 只进 `badges` 展示文字——机读回执缺「订单 id」「手续费」顶层字段，消费方只能解析展示字符串；
- 仓内没有产出机读成交回执（含手续费）并从回执重算持仓与现金变化、验证「手续费计入现金变化」的账本/对账口径器；
- `scripts/test-securities-trading-stories.mjs` 只覆盖 `us-sec-account-summary` 与 `us-sec-deterministic-replay`。

## What Changes

1. 新增 `lib/securities-fill-receipt.js`：
   - `normalizeFillReceipt(raw, opts)`：把服务成交行（Decimal(8) / `filled_at` / `commission` 别名）归一为机读回执字段 `order_id`/`symbol`/`side`/`quantity`/`price`/`ts`/`fee` 及派生 `notional`/`cash_delta`；严格模式缺字段具名报错（缺 fee 抛 `MISSING_FEE`，不默认 0、不推算费率）；读面非严格模式缺字段保持 `null` + `complete=false` + `missing`，不造假。
   - `PaperFillLedger`：市价单立即成交的仓内账本，逐笔产出机读回执（全字符串字段，Decimal(8) BigInt 定点避免浮点误差）；余额不足/持仓不足/非市价单/重复订单 id 具名拒绝且账户不变；`summary()` 返回 account（现金/账面权益/持仓数）、positions、last_fill；`reconcile()` 复算对账。
   - `reconcileFillReceipts({receipts, summary, recentFills, openingCash, openingPositions})`：按时间顺序重放回执，逐笔校验现金变化 = 期初 + 买卖净额 − 手续费总额（买入 `-(notional+fee)`、卖出 `+(notional-fee)`），持仓数量与加权均价逐标的对照，`last_fill` 与最新回执逐字段对照，`recentFills` 按 `order_id` 逐笔核对数量/价格/手续费；任何漂移具名报错（`CASH_MISMATCH` / `POSITION_*` / `LAST_FILL_MISMATCH` / `RECENT_FILL_*`）。
2. 新增 `server/routes/securities-fill-receipts.js` 并在 `server.js` 注册：
   - `POST /api/securities-trading/paper/orders`（市价单 → 机读回执）、`GET /api/securities-trading/paper/orders/{orderId}/receipt`（按订单 id 读回执）、`GET /api/securities-trading/paper/accounts/{accountId}`（账户摘要）、`.../fills`（回执列表）、`.../reconciliation`（对账）。
   - `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 由 `scripts/rbac-host-wire-gen.mjs` 重新生成收编新写路由。
3. `lib/board-adapters.js`：`PaperTradingBoardAdapter` 的 fills 行改用 `normalizeFillReceipt`，顶层暴露 `order_id` / `fee`（及 `notional` / `cash_delta`）机读字段；上游缺字段时保持 `null` 不捏造；`last_fill` 仍保持蓝图演示回执的五键契约。
4. 测试与场景证据：
   - `lib/securities-fill-receipt.test.mjs`（11 条）与 `server/routes/securities-fill-receipts.test.js`（3 条含真实 loopback HTTP）；`scripts/test-paper-trading-board.mjs` 补 fills 行机读字段断言。
   - `scripts/test-securities-trading-stories.mjs` 新增 `us-sec-fill-receipt.acc-sec-fr-1` / `.acc-sec-fr-2` 两条场景判据（市价单回执全机读字段 + REST/看板读面；三笔买卖回执与账户摘要逐笔对账、现金 98849.18 含手续费 8.82，忽略手续费 98858 被 `CASH_MISMATCH` 抓住）。
   - `acceptance.yaml` 声明 2 条场景；`product-blueprints/securities-trading.yaml` 为 `us-sec-fill-receipt` 登记 `links.changes: [securities-fill-receipt-evidence]` 并追加 history v5（version 4→5，status 保持 draft，不手改 verified）。

## 判据口径

- `acc-sec-fr-1`：Given 一次成功的市价单（`PaperFillLedger.placeMarketOrder` 与 REST `POST /paper/orders` 均真跑）；When 读取成交回执（账本返回值 + `GET /paper/orders/{id}/receipt` + 看板 fills 块）；Then `order_id`/`price`/`quantity`/`ts`/`fee` 全部为非空机读字符串且逐字段一致，`status=FILLED`、`notional=1250`、`cash_delta=-1255`；看板 fills 行顶层 `order_id`/`fee` 不再是展示文字。
- `acc-sec-fr-2`：Given 3 笔回执（BUY 100@10.5 手续费 5、BUY 50@10.8 手续费 2.7、SELL 40@11.2 手续费 1.12）；When 与账户摘要持仓（110 @ 10.6）与最近成交（o-3 40@11.2）及看板读面逐笔对照；Then 每笔数量/价格/手续费按 `order_id` 一致；现金 `100000 + 448 - 1550 - 8.82 = 98849.18`，`expected_without_fees=98858`，`fees_total=8.82`，差额恰为手续费；反例：把现金写成 98858 触发 `CASH_MISMATCH`，最近成交价格漂移触发 `LAST_FILL_MISMATCH`。

## 非目标与证据边界

- 不接真实券商、不猜费率：手续费由下单请求/成交事件显式给出；仓内账本是成交回执/对账口径器（与 us-sec-deterministic-replay 同款），不把模拟服务本体搬进本仓，不伪造 paper.finddatatech.cloud 线上实测回执。
- 不改 `product-blueprints/*.yaml` 的故事正文与 draft 状态；不改历史归档；不把故事状态手改成 verified（由 Tide gate/verdict 按证据判定）。