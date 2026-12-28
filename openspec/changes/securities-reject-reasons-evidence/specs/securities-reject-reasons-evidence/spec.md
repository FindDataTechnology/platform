# Delta for securities-reject-reasons-evidence

## Purpose

锁定 securities-trading 蓝图故事 `us-sec-reject-reasons`（拒单有明确原因码，不静默失败）两条验收场景的可执行判据：模拟账户 `cash_balance` 低于买单所需时提交市价买单，必须以明确原因码 `INSUFFICIENT_CASH`（余额不足）拒绝且账户、持仓、成交、订单不变（acc-sec-rj-1）；对标的不存在的订单提交市价/一句话/限价单，必须以 `SYMBOL_NOT_TRADABLE`（标的不可交易）拒单并点名标的，且与余额不足 `INSUFFICIENT_CASH`、数量不合规 `INVALID_QUANTITY` 的原因码两两不同（acc-sec-rj-2）。

## ADDED Requirements

### Requirement: 余额不足的市价买单以 INSUFFICIENT_CASH 具名拒绝且账户不变

`lib/securities-fill-receipt.js`（`PaperFillLedger.placeMarketOrder` / `REJECTION_CODES`）与 `server/routes/securities-fill-receipts.js` 的市价单 REST 面 SHALL 在账户可用现金低于委托所需（成交额 + 手续费）时以 `error.code=INSUFFICIENT_CASH` 拒绝，错误说明 MUST 含「余额不足」且 `field=cash_balance`；响应 MUST 为 HTTP 422、`ok=false` 且不携带 `receipt`/`fill`；拒单后账户摘要、持仓、成交与回执 MUST 与拒单前逐字段一致，同一账户的合法小额买单 MUST 仍能正常成交。

#### Scenario: cash_balance 低于买单所需时市价买单被拒且账本不变

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-reject-reasons --scenario acc-sec-rj-1`
- **THEN** 退出 0：`startingCash=500` 的模拟账户提交 100 股 @10 + 手续费 5（所需 1005）的结构化市价买单与一句话市价买单「买入 100 股 600519」均返回 422 `error.code=INSUFFICIENT_CASH`（`message` 含「余额不足」、`field=cash_balance`，无 `receipt`/`fill`）；账户摘要/持仓/成交逐字段不变且不入账；同一账户改下 10 股 @10 + 手续费 5 正常成交（`FILLED`，现金 395）

### Requirement: 标的不可交易的订单以 SYMBOL_NOT_TRADABLE 具名拒绝并区别于余额/数量问题

市价单（结构化与一句话）与限价单 SHALL 在标的未登记为可交易（默认登记 `600519`、`007355`，可经 `tradableSymbols` 注入覆盖）时以 `error.code=SYMBOL_NOT_TRADABLE` 拒绝，错误 MUST 含「标的不可交易」并点名 `field=symbol` 与 `symbol` 原值；响应 MUST 为 HTTP 422、`ok=false` 且不携带 `receipt`/`fill`，限价单 MUST NOT 落单或记账；`SYMBOL_NOT_TRADABLE` MUST 与 `INSUFFICIENT_CASH`、`INVALID_QUANTITY` 两两不同；拒单后账户/订单/流水 MUST 逐字段不变，可交易标的 MUST 仍能正常成交。

#### Scenario: 标的不存在的订单被拒且原因码区别于余额与数量问题

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-reject-reasons --scenario acc-sec-rj-2`
- **THEN** 退出 0：现金充足账户对标的 `999999` 提交市价单、一句话市价单「买入 100 股 999999」与限价单均返回 422 `error.code=SYMBOL_NOT_TRADABLE`（`message` 含「标的不可交易」与 `999999`、`field=symbol`、`symbol=999999`，无 `receipt`/`fill`，限价单不落单不记账）；账户/订单/流水逐字段不变；对照的余额不足返回 `INSUFFICIENT_CASH`、数量不合规返回 `INVALID_QUANTITY`（`field=quantity`），三种原因码两两不同；可交易标的 `600519` 正常成交（`FILLED`，现金 98995）

### Requirement: 故事场景判据以可复跑探针与单测为证据，不手改故事状态

`us-sec-reject-reasons` 的两条场景判据 SHALL 由 `node scripts/test-securities-trading-stories.mjs --story us-sec-reject-reasons --scenario <id>` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；直接相关的 lib 单测与路由测试 MUST 保持通过。仓内模拟盘账本 + 注入模拟行情源的确定性口径 MUST NOT 被表述为 `paper.finddatatech.cloud` 线上带日期真实回执；故事 `status` MUST 保持 `draft`，不得手改 `verified`（由 Tide gate/verdict 判定）。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-reject-reasons-evidence` 并检视 `product-blueprints/securities-trading.yaml`
- **THEN** 2 条 dotted 场景声明 valid；`us-sec-reject-reasons` 的 `links.changes` 含 `securities-reject-reasons-evidence`；故事 `status` 仍为 `draft`（不手改 `verified`）