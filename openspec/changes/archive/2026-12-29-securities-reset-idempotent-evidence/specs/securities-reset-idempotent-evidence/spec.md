# Delta for securities-reset-idempotent-evidence

## Purpose

锁定 securities-trading 蓝图故事 `us-sec-reset-idempotent`（重置幂等——连点两次复位结果一致）两条验收场景的可执行判据：演示账户已有交易流水时连续执行两次重置，两次都返回成功、最终账户摘要等于初始值且无重复初始化痕迹（acc-sec-ri-1）；非演示账户请求重置被拒绝且账户无变化（acc-sec-ri-2）。同时锁住复位回执与对账口径，以及故事场景判据以可复跑探针与单测为证据、不手改故事状态的证据边界。

## ADDED Requirements

### Requirement: 演示账户重置幂等且最终账户摘要等于初始值

`lib/securities-fill-receipt.js` 的 `PaperFillLedger` SHALL 支持布尔构造参数 `demo`（默认 `false`；非布尔 MUST 抛 `INVALID_DEMO`），仅 `demo=true` 的演示账户可调用 `reset(options)`。`reset` MUST 恢复期初现金、将 `openingPositions` 重建为单份、清空成交与订单并归零自动订单序号，返回 `schema=securities-account-reset/1` 的机读回执（含 `cleared`/`before`/`after`/`reconciliation`）；连续调用 MUST 都成功且结果一致。`POST /api/securities-trading/paper/accounts/:accountId/reset` SHALL 返回 200 `{ok:true,...回执}`，未知账户 404 `ACCOUNT_NOT_FOUND`，非法 `ts` 400 `INVALID_TIME` 且账本不变。

#### Scenario: acc-sec-ri-1

- **GIVEN** 演示账户 `paper-demo`（`demo: true`，`startingCash=100000`，期初持仓 `007355×10 @3.81`）已有 2 笔成交流水（BUY 100 股 600519 @10.5 fee 5 → SELL 40 股 @11.2 fee 1.12，现金 99391.88、`fills_count=2`）
- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-reset-idempotent --scenario acc-sec-ri-1`（即连续两次 `POST /api/securities-trading/paper/accounts/paper-demo/reset`）
- **THEN** 退出 0 并输出 `pass us-sec-reset-idempotent.acc-sec-ri-1`：两次均 HTTP 200 `ok=true`、`schema=securities-account-reset/1`、`reconciliation.ok=true`（`reconcileAccountReset` 对账结论：复位后现金等于期初、持仓等于期初单份、`fills_count=0`、`last_fill=null`）；第一次 `cleared={positions:2,fills:2,orders:2}`，第二次 `cleared={positions:1,fills:0,orders:0}`（只剩期初持仓、无残留流水）；第二次 `before` 等于第一次 `after`，两次 `after` 逐字段相同；最终账户摘要与初始摘要逐字段一致（现金 100000、期初持仓单份 `007355×10`、`fills_count=0`、`last_fill=null`），旧回执 404；复位后下一笔自动订单号为 `ord-paper-demo-000001` 且对账通过

### Requirement: 非演示账户重置被拒绝且账户无变化

`PaperFillLedger.reset` 对 `demo=false` 的非演示账户 MUST 抛 `FillReceiptError`，错误码 `RESET_NOT_ALLOWED` 且 `field=accountId`，且不得改动账户摘要、成交回执与订单的任何字段；REST 面 MUST 把 `RESET_NOT_ALLOWED` 映射为 HTTP 403 `ok=false`、`error.code=RESET_NOT_ALLOWED`、`error.field=accountId`，原订单回执 MUST 仍可读、对账 MUST 仍通过。

#### Scenario: acc-sec-ri-2

- **GIVEN** 非演示账户 `pt-live`（未带 `demo: true`）已有 1 笔成交流水（`order_id=ri-live-1`）
- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-reset-idempotent --scenario acc-sec-ri-2`（即 `POST /api/securities-trading/paper/accounts/pt-live/reset`）
- **THEN** 退出 0 并输出 `pass us-sec-reset-idempotent.acc-sec-ri-2`：HTTP 403 `ok=false`、`error.code=RESET_NOT_ALLOWED`、`error.field=accountId`；账户摘要与成交流水与请求前逐字段一致、原回执仍可读、对账仍通过；旁证未知账户重置 404 `ACCOUNT_NOT_FOUND`

### Requirement: 故事场景判据以可复跑探针与单测为证据，不手改故事状态

`us-sec-reset-idempotent` 的两条场景判据 SHALL 由 `node scripts/test-securities-trading-stories.mjs --story us-sec-reset-idempotent --scenario <id>` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；直接相关的 lib 单测与路由测试（`lib/securities-fill-receipt.test.mjs`、`server/routes/securities-fill-receipts.test.js`，含真实 loopback HTTP）MUST 保持通过。仓内模拟盘账本 + REST 面的确定性口径 MUST NOT 被表述为 `paper.finddatatech.cloud` 线上带日期真实回执；故事 `status` MUST 保持 `draft`，不得手改 `verified`（由 Tide gate/verdict 判定）。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-reset-idempotent-evidence` 并检视 `product-blueprints/securities-trading.yaml`
- **THEN** 2 条 dotted 场景声明 valid；`us-sec-reset-idempotent` 的 `links.changes` 含 `securities-reset-idempotent-evidence`；故事 `status` 仍为 `draft`（不手改 `verified`）