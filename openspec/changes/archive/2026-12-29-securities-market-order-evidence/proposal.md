---
stories:
  - us-sec-market-order
---

# securities-trading 市价单故事证据：一句话下单 → 成交 → 持仓更新，无行情 no_quote

## Stories

- us-sec-market-order

## Why

`us-sec-market-order`（一句话市价单，即时看到成交与持仓变化）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——蓝图无法把它判成 verified。

仓内已有 `lib/securities-fill-receipt.js` 的 `PaperFillLedger` 市价单账本与 `server/routes/securities-fill-receipts.js` 的成交回执 REST 面（us-sec-fill-receipt），但故事要求的两条链路还缺：

- 一句话下单：`placeMarketOrder` 只接受结构化 `symbol/side/quantity/price`，没有解析 demo 句型「买入 100 股 600519」的入口；
- 行情缺失边界：没有行情源与 `no_quote` 拒绝路径；无行情时下单会怎样、账本是否保持不变、只读账户/持仓/成交路径是否仍可用，没有可执行判据；
- 「即时看到成交价与持仓变化」：POST 下单响应只有 `receipt`，没有 `fill`、成交后持仓（quantity/avg_price）与账户摘要；
- `scripts/test-securities-trading-stories.mjs` 只覆盖 us-sec-account-summary / us-sec-deterministic-replay / us-sec-fill-receipt / us-sec-limit-order，没有 `acc-sec-3` / `acc-sec-4`。

## What Changes

1. `lib/securities-fill-receipt.js`：
   - 新增 `parseMarketOrderSentence(sentence)`：解析中文一句话市价单（`买入 100 股 600519` / `卖出 100 股 600519`，兼容全角数字与无空格），非法句型具名抛 `INVALID_ORDER_SENTENCE`；与结构化字段冲突抛 `ORDER_CONFLICT`。
   - `PaperFillLedger` 支持注入 `quoteProvider`：`placeMarketOrder({ sentence, ... })` 缺 `price` 时向行情源取价（行情对象可带 `fee`，不默认 0、不推算费率）；行情源缺失或无报价时抛 `FillReceiptError` code=`no_quote` 且账本/现金/持仓/成交**完全不变**；显式 `price` 的既有回执路径保持兼容。
2. `server/routes/securities-fill-receipts.js`：
   - 既有 `POST /api/securities-trading/paper/orders` 接受 `{ sentence }` 下单，响应在 `receipt` 之外同时返回 `fill`（同回执）、`position`（该标的成交后持仓 `symbol/quantity/avg_price`）与 `summary`（账户/持仓/最近成交）；`no_quote` 映射 HTTP 409。
   - 只读端点（账户摘要 / 持仓 / 成交 / 按订单 id 读回执 / 对账）不依赖行情，行情缺失时仍返回 200。
   - 复用既有已注册路由与 RBAC 收编，不改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`，避免上次自动落地 main 的冲突面。
3. 测试与场景证据：
   - `lib/securities-fill-receipt.test.mjs` 增补句型解析、行情源成交与加权均价更新、结构化冲突、`no_quote` 状态不变单测；`server/routes/securities-fill-receipts.test.js` 增补一句话下单响应、真实 loopback HTTP 与 `no_quote` 只读路径保留测试。
   - `scripts/test-securities-trading-stories.mjs` 新增 `us-sec-market-order.acc-sec-3` / `.acc-sec-4` 两条场景判据。
   - `acceptance.yaml` 声明 2 条场景；蓝图 `us-sec-market-order` 登记 `links.changes: [securities-market-order-evidence]` 并追加 history v8（故事正文/验收/`status: draft` 不变，不手改 verified）。

## 判据口径

- `acc-sec-3`：Given 校验 `market-catalog.json` 的 `fd-paper-trading` 在册且描述含「调用者身份逐请求委托（进站 Authorization 转发）」、Authorization 头模板与 paper.finddatatech.cloud 地址，`web/public/domains.json` intro 含 demo 句型「买入 100 股 600519」、`dossier.solves[0]` 含「市价单返回 FILLED 与成交价」；When 通过 REST `POST /api/securities-trading/paper/orders` 用 `{ sentence: "买入 100 股 600519" }` 连续下两笔市价单（测试向账本注入模拟行情源：12.5/13.5，手续费各 5）；Then 第一笔返回 200 与 `status=FILLED` 回执（`price=12.5`、`quantity=100`、`fee=5`、带日期 `ts`、`notional=1250`、`cash_delta=-1255`）、`fill` 与 `receipt` 同形、`position={600519,100,12.5}`、现金 98745；第二笔后 `position={600519,200,13}`（数量与加权均价按成交更新）、现金 97390；GET 账户/持仓/成交/按订单 id 回执与对账全部一致且 `reconciliation.ok=true`。
- `acc-sec-4`：Given `web/public/domains.json` boundaries 含「当前没有实时行情，下单会返回 no_quote；只读账户/持仓/成交可用」；When 先成交一笔建立只读数据后断开行情源再下市价单（以及未注入行情源的默认账本）；Then POST 返回 409 且 `error.code=no_quote`、响应不含 `receipt`/`fill`、账本摘要逐字段不变；只读 GET 账户/持仓/成交/按订单 id 回执/对账仍全部 200 且内容与拒单前一致。

## 非目标与证据边界

- 不接真实券商、不伪造 paper.finddatatech.cloud 线上带日期回执：本包证据来自仓内 `PaperFillLedger` 账本与 REST 路由真跑，成交价/手续费由测试注入的 `quoteProvider` 给出（模拟行情源，非线上实时行情）；线上 `paper.finddatatech.cloud` 的带日期下单回执与真实 `no_quote` 回执仍未在本环境取得，故事 `status` 保持 `draft`。
- 不改 `product-blueprints/*.yaml` 的故事正文与验收场景（`status: draft` 保持不改）；不改历史归档；不把故事状态手改成 verified（由 Tide gate/verdict 按证据判定）。