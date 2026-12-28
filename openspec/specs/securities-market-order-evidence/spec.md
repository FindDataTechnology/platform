# securities-market-order-evidence Specification

## Purpose

锁定 `us-sec-market-order` 故事的场景判据与双侧登记：一句话「买入 100 股 600519」经既有市价单 REST 面成交并即时返回成交价、fill 与持仓数量/均价变化（acc-sec-3）；没有实时行情时下单返回 `no_quote`、账本不变且只读账户/持仓/成交/回执/对账路径保留（acc-sec-4）。

## Requirements

### Requirement: us-sec-market-order 的验收以一句话市价单账本/路由真跑与无行情 no_quote 边界为证据源

securities-trading 蓝图的 `us-sec-market-order` SHALL 以 `lib/securities-fill-receipt.js`（`parseMarketOrderSentence` / `PaperFillLedger` 含 `quoteProvider`）与 `server/routes/securities-fill-receipts.js` 的市价单 REST 面为验收对象；判据 MUST 是可执行断言，句型缺字段、成交价/手续费缺失、`no_quote` 未具名或只读路径不可用时 MUST 报红。

#### Scenario: 一句话「买入 100 股 600519」成交并即时返回成交价与持仓变化

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-market-order --scenario acc-sec-3`
- **THEN** 退出 0：`POST /api/securities-trading/paper/orders` 接受 `{ sentence: "买入 100 股 600519" }`，返回 `FILLED` 回执（`price`/`quantity`/`ts`/`fee`/`notional`/`cash_delta` 机读字符串）与 `fill`/`position`/`summary`；连续两笔买入后持仓 `{600519, 200, avg_price 13}`、现金 `97390`；GET 账户摘要/成交/按订单 id 回执与对账全部一致

#### Scenario: 没有实时行情时下单返回 no_quote 且只读路径保留

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-market-order --scenario acc-sec-4`
- **THEN** 退出 0：行情源断开后 `POST /api/securities-trading/paper/orders` 返回 409 `error.code=no_quote`、无 `receipt`/`fill`、账本摘要逐字段不变；只读 GET 账户摘要/持仓/成交/按订单 id 回执/对账仍全部 200；未注入行情源的默认账本同样返回 `no_quote`

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-market-order-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/securities-trading.yaml` 的 `us-sec-market-order` 的 `links.changes` 含 `securities-market-order-evidence`，且 status 仍为 draft