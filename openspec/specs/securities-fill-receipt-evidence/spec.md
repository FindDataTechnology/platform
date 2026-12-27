# securities-fill-receipt-evidence Specification

## Purpose

锁定 `us-sec-fill-receipt` 故事的场景判据与双侧登记：成功市价单的成交回执字段全部机读且与 REST/看板读面逐字段一致（acc-sec-fr-1）；回执与账户摘要持仓/最近成交逐笔一致且手续费计入现金变化（acc-sec-fr-2）。

## Requirements

### Requirement: us-sec-fill-receipt 的验收以机读成交回执、账户摘要逐笔对账与看板读面为证据源

securities-trading 蓝图的 `us-sec-fill-receipt` SHALL 以 `lib/securities-fill-receipt.js`（`PaperFillLedger` / `normalizeFillReceipt` / `reconcileFillReceipts`）、`server/routes/securities-fill-receipts.js` 的 REST 面以及 `lib/board-adapters.js` 的 `PaperTradingBoardAdapter` fills 行机读字段为验收对象；判据 MUST 是可执行断言，字段缺失、漂移或手续费未计入现金变化时 MUST 具名报红。

#### Scenario: 成功市价单的成交回执字段全部机读

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-fill-receipt --scenario acc-sec-fr-1`
- **THEN** 退出 0：`PaperFillLedger.placeMarketOrder` 与 REST `POST /api/securities-trading/paper/orders` 产出 `status=FILLED` 的回执，`order_id`/`price`/`quantity`/`ts`/`fee` 全部为非空机读字符串且与 `GET /api/securities-trading/paper/orders/{orderId}/receipt` 逐字段一致；`notional=1250`、`cash_delta=-1255`；看板 fills 行顶层暴露 `order_id`/`fee`（不再是仅存在于 `href`/`badges` 的展示文字）

#### Scenario: 回执与账户摘要持仓/最近成交逐笔一致且手续费计入现金变化

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-fill-receipt --scenario acc-sec-fr-2`
- **THEN** 退出 0：3 笔回执（BUY 100@10.5 手续费 5、BUY 50@10.8 手续费 2.7、SELL 40@11.2 手续费 1.12）与账户摘要逐笔对照数量/价格/手续费一致，持仓 110 @ 10.6、最近成交 o-3 40@11.2；现金 `100000 + 448 - 1550 - 8.82 = 98849.18`，`expected_without_fees=98858`、`fees_total=8.82`；反例 98858 触发 `CASH_MISMATCH`、最近成交价格漂移触发 `LAST_FILL_MISMATCH`

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-fill-receipt-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/securities-trading.yaml` 的 `us-sec-fill-receipt` 的 `links.changes` 含 `securities-fill-receipt-evidence`，且 status 仍为 draft
