---
lane: fix
stories:
  - us-sec-reset-idempotent
---

# Change: securities-reset-idempotent-evidence

## Stories

- `us-sec-reset-idempotent` — 重置幂等——连点两次复位结果一致（r-trader / r-steward，securities-trading）。

## Why

`product-blueprints/securities-trading.yaml` 的 `us-sec-reset-idempotent`（「重置幂等——连点两次复位结果一致」，`status: draft`）要求：演示账户已有交易流水时连续执行两次重置，两次都返回成功且最终账户摘要等于初始值、无重复初始化痕迹（acc-sec-ri-1）；非演示账户请求重置被拒绝且账户无变化（acc-sec-ri-2）。

基线 main（`5c215bb79e676ae5a1330b573419894b5713ce76`）上的 `lib/securities-fill-receipt.js` 只有 `PaperFillLedger` 的市价单账本与 `server/routes/securities-fill-receipts.js` 的只读/下单 REST 面，没有账户复位能力：既没有 `demo` 账户标记与 `reset()`，也没有 `POST /api/securities-trading/paper/accounts/:accountId/reset` 路由，两条验收场景无法判过。此前同类候选曾进过集成分支但未能落地 main，本次基于当前 main 重新做最小必要实现，避开此前冲突的 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` / `server.js`（复位路由挂在已注册的 `registerSecuritiesFillReceiptRoutes` 内，不改这三个文件）。

本 change 同时按 story-evidence 约定补充 `acceptance.yaml` 场景声明与 `links.changes` 登记，使实时缺口扫描不再把 `us-sec-reset-idempotent` 判为无载体故事缺口；故事 `status` 保持 `draft`，不手改 `verified`，不改历史归档。

## What Changes

1. `lib/securities-fill-receipt.js`：
   - 新增导出 `ACCOUNT_RESET_SCHEMA = "securities-account-reset/1"` 与纯函数 `reconcileAccountReset({ summary, startingCash, openingPositions })`（复位后账户摘要 ↔ 期初状态对账：现金等于期初、持仓等于期初单份、无成交残留、`last_fill=null`，任一漂移具名进 `errors`）。
   - `PaperFillLedger` 构造参数新增 `demo = false`（非布尔值抛 `INVALID_DEMO`）；把初始态重建抽成 `#restoreInitialState()`（现金回 `startingCash`、持仓按 `openingPositions` 重建单份、清空成交/订单并把序号归零），构造与 `reset()` 共用同一份逻辑。
   - 新增 `reset(options)`：仅 `demo=true` 的账户可调用，非演示账户抛 `RESET_NOT_ALLOWED`（`field=accountId`）且账本逐字段不变；校验 `ts`（缺省取当前时间，非法抛 `INVALID_TIME`）；返回 `{ schema, account_id, reset_at, cleared:{positions,fills,orders}, before, after, reconciliation }` 机读复位回执；连续多次调用结果一致（幂等，期初持仓不叠加、序号回初始）。
   - `defaultPaperFillLedger` 以 `demo: true` 构造（仓内默认模拟账户即演示账户）；其它构造默认 `demo=false`，重置被拒。
2. `server/routes/securities-fill-receipts.js`：新增 `POST /api/securities-trading/paper/accounts/:accountId/reset`（未知账户 404 `ACCOUNT_NOT_FOUND`；非演示账户 403 `RESET_NOT_ALLOWED`；坏时间戳 400 `INVALID_TIME`；成功 200 `{ok:true, ...复位回执}`），`sendError` 增加 403 映射；不改 `server.js`（路由仍由已注册的 `registerSecuritiesFillReceiptRoutes` 挂载）。
3. `lib/securities-fill-receipt.test.mjs` / `server/routes/securities-fill-receipts.test.js`：补重置幂等、非演示被拒、坏入参/坏时间戳、`reconcileAccountReset` 漂移具名报错与 REST 路由用例；既有两处 loopback HTTP 用例的 `routes.post.length` 断言因新增一条 POST 路由由 1 更新为 2。
4. `scripts/test-securities-trading-stories.mjs`：新增 `resetIdempotentAcc1`（`acc-sec-ri-1`）与 `resetNonDemoAcc2`（`acc-sec-ri-2`）两条场景探针并注册到 `CHECKS`。
5. `openspec/changes/securities-reset-idempotent-evidence/*`：新增 `.openspec.yaml`、`proposal.md`、`acceptance.yaml`（两条 `command-succeeds` 场景声明）、`tasks.md`、`tasks.yaml`、`specs/securities-reset-idempotent-evidence/spec.md`，并同步 `openspec/specs/securities-reset-idempotent-evidence/spec.md`。
6. `product-blueprints/securities-trading.yaml`：为 `us-sec-reset-idempotent` 登记 `links.changes: [securities-reset-idempotent-evidence]`，`version` 12→13、`updated` 置 2026-12-29 并追加 `history` v13；不改故事正文、acceptance 文本与 `status: draft`。
7. `docs/tide/sprints/sprint-20261229-092128/pkt-026-change-summary/instance.json`：按 doc-change-summary@1.0.0 补全对象实例并置 `status=review`。

## 判据口径

- `acc-sec-ri-1`：Given 演示账户 `paper-demo`（`demo: true`，`startingCash=100000`，期初持仓 `007355×10 @3.81`）已有 2 笔成交流水（BUY 100 股 600519 @10.5 fee 5 → SELL 40 股 @11.2 fee 1.12，现金 99391.88、`fills_count=2`）；When 连续两次 `POST /api/securities-trading/paper/accounts/paper-demo/reset`；Then 两次都返回 HTTP 200 `ok=true`、`schema=securities-account-reset/1`、`reconciliation.ok=true`；第一次 `cleared={positions:2,fills:2,orders:2}`，第二次 `cleared={positions:1,fills:0,orders:0}`（只剩期初持仓、无残留流水）；第二次 `before` 等于第一次 `after`，两次 `after` 逐字段相同；最终 `GET` 账户摘要与初始摘要逐字段一致（现金 100000、期初持仓单份 `007355×10`、`fills_count=0`、`last_fill=null`），旧回执 404；复位后下一笔自动订单号回到 `ord-paper-demo-000001` 且对账通过。
- `acc-sec-ri-2`：Given 非演示账户 `pt-live`（未带 `demo: true`）已有 1 笔成交流水；When `POST /api/securities-trading/paper/accounts/pt-live/reset`；Then HTTP 403 `ok=false`、`error.code=RESET_NOT_ALLOWED`、`error.field=accountId`，账户摘要与成交流水逐字段不变、原回执仍可读、对账仍通过；旁证未知账户重置 404 `ACCOUNT_NOT_FOUND`。
- 直接相关测试：`node --test lib/securities-fill-receipt.test.mjs server/routes/securities-fill-receipts.test.js`（含真实 loopback HTTP 下单/对账与路由错误映射）。

## Non-goals

- 不接 `paper.finddatatech.cloud` 线上模拟盘服务，不伪造带日期的线上真实复位回执，不把 `us-sec-reset-idempotent` 改成 `verified`；
- 不改 `lib/securities-limit-order.js` / `lib/securities-order-history.js` 的独立限价单账本口径（本包复位对象是 `PaperFillLedger` 账户摘要与成交/订单流水）；
- 不改 `lib/rbac-host-routes.js`、`rbac/services/facet-host.json`、`server.js`（避开上次落地冲突面）；
- 不改 `product-blueprints/securities-trading.yaml` 的故事正文、acceptance 文本、`status` 或历史归档条目（仅登记 links.changes 与版本/历史追加）。

## Impact

- 代码：`lib/securities-fill-receipt.js`、`server/routes/securities-fill-receipts.js`、`lib/securities-fill-receipt.test.mjs`、`server/routes/securities-fill-receipts.test.js`、`scripts/test-securities-trading-stories.mjs`。
- 规格/文档：`openspec/changes/securities-reset-idempotent-evidence/*`、`openspec/specs/securities-reset-idempotent-evidence/spec.md`、`product-blueprints/securities-trading.yaml`、`docs/tide/sprints/sprint-20261229-092128/pkt-026-change-summary/instance.json`。
- 无新增运行时依赖。