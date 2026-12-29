# Delta for securities-reset-demo-evidence

## Purpose

锁定 securities-trading 蓝图故事 `us-sec-reset-demo`（试完一键复位，演示账户可复用）的唯一验收场景 acc-sec-7：演示账户已有持仓与成交（与 `web/public/domains.json` 的 demo.sample 实录同状态）时，`POST /api/securities-trading/paper/accounts/:accountId/reset`（蓝图点名 `POST /api/v1/accounts/{id}/reset` 的仓内账本面）一键清空持仓与成交、现金与权益回到初始值 100000，并给出可对账的复位回执，复位后账户可继续下单复用。同时锁住复位写路由进入 RBAC 宿主路由表，以及故事场景判据以可复跑探针与单测为证据、不手改故事状态、不伪造线上回执的证据边界。

## ADDED Requirements

### Requirement: 演示账户一键复位清空持仓与现金回初始值

`lib/securities-fill-receipt.js` 的 `PaperFillLedger`（`demo=true` 演示账户）SHALL 在 `reset(options)` 时清空持仓、成交回执与订单并归零自动订单序号，将现金与权益恢复到期初 `startingCash`（期初无持仓时持仓为空），返回 `schema=securities-account-reset/1` 复位回执；`POST /api/securities-trading/paper/accounts/:accountId/reset` SHALL 返回 HTTP 200 `{ok:true,...回执}`；未知账户 MUST 404 `ACCOUNT_NOT_FOUND`，非演示账户 MUST 403 `RESET_NOT_ALLOWED`；该写路由 MUST 被 `scripts/rbac-host-wire-gen.mjs` 收编进 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`。

#### Scenario: acc-sec-7

- **GIVEN** 演示账户 `pt-trial`（`demo: true`，期初现金 `100000`、期初无持仓）已有与 `demo.sample` 同状态的持仓与成交（现金 `69884.16`、权益 `100000`、持仓 `007355×7904 @3.81020243`、最近成交 `BUY 7894 @ 3.81` @ `2026-10-26T07:04:06Z`、`fills_count=2`）
- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-reset-demo --scenario acc-sec-7`（即 `POST /api/securities-trading/paper/accounts/pt-trial/reset`）
- **THEN** 退出 0 并输出 `pass us-sec-reset-demo.acc-sec-7`：HTTP 200 `ok=true`、`schema=securities-account-reset/1`、`cleared={positions:1,fills:2,orders:2}`、`before` 与复位前摘要逐字段一致；`after.account.cash_balance=equity=100000`、`open_positions=0`、`positions=[]`、`fills_count=0`、`last_fill=null`、`reconciliation.ok=true`；只读面回读同源（旧回执 404、对账 `NO_RECEIPTS`、拆解为空账户），篡改摘要被 `reconcileAccountReset` 具名拒绝（`RESET_CASH_MISMATCH` / `RESET_POSITIONS_MISMATCH`）；复位后可复用（重新下单 `ord-pt-trial-000001`、现金 `98995`、`fills_count=1`）；未知账户复位 404 `ACCOUNT_NOT_FOUND`

### Requirement: 故事场景判据以可复跑探针与单测为证据，不手改故事状态

`us-sec-reset-demo` 的场景判据 SHALL 由 `node scripts/test-securities-trading-stories.mjs --story us-sec-reset-demo --scenario acc-sec-7` 产出真实读数并与 `acceptance.yaml` 声明对应；相关 lib 单测、真实 loopback HTTP 路由测试与 RBAC 宿主路由校验 MUST 保持通过。仓内账本 + REST 的确定性口径 MUST NOT 表述为 `paper.finddatatech.cloud` 线上带日期真实回执；`evidence.reset_ok` MUST NOT 本地伪造；故事 `status` MUST 保持 `draft`，不得手改 `verified`。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-reset-demo-evidence` 并检视 `product-blueprints/securities-trading.yaml`
- **THEN** 1 条 dotted 场景声明 valid；`us-sec-reset-demo` 的 `links.changes` 含 `securities-reset-demo-evidence`；故事 `status` 仍为 `draft`（不手改 `verified`）
