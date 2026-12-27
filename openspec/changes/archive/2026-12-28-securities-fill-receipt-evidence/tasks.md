# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/securities-fill-receipt.js`（`normalizeFillReceipt` 机读回执归一 / 缺 fee 具名报错不默认 0 / `PaperFillLedger` 市价单立即成交账本逐笔产出全字符串回执并拒绝余额不足·持仓不足·非市价单·重复订单 id / `reconcileFillReceipts` 重放回执逐笔校验现金变化=期初+买卖净额−手续费总额、持仓数量与加权均价、last_fill、recentFills 逐笔按 order_id 对账并具名报错）与 `server/routes/securities-fill-receipts.js`（`POST /api/securities-trading/paper/orders`、`GET .../orders/{orderId}/receipt`、`.../accounts/{accountId}`、`.../fills`、`.../reconciliation`）并在 `server.js` 注册、`lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 重新生成收编；`lib/board-adapters.js` 的 `PaperTradingBoardAdapter` fills 行改用 `normalizeFillReceipt` 并顶层暴露 `order_id`/`fee`/`notional`/`cash_delta` 机读字段（缺字段保持 `null` 不捏造）；新增 `lib/securities-fill-receipt.test.mjs`（11 条）与 `server/routes/securities-fill-receipts.test.js`（3 条含真实 loopback HTTP），`scripts/test-paper-trading-board.mjs` 补 fills 行机读字段断言；扩展 `scripts/test-securities-trading-stories.mjs` 增加 `us-sec-fill-receipt.acc-sec-fr-1` / `.acc-sec-fr-2` 两条场景判据；在 `acceptance.yaml` 以 `command-succeeds` 声明 2 条场景，并在 `product-blueprints/securities-trading.yaml` 为 `us-sec-fill-receipt` 登记 `links.changes: [securities-fill-receipt-evidence]` 并追加 history v5（status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-securities-trading-stories.mjs --story us-sec-fill-receipt --scenario acc-sec-fr-1` 与 `--scenario acc-sec-fr-2`，两条均 `pass`；`node --test lib/securities-fill-receipt.test.mjs server/routes/securities-fill-receipts.test.js` 14/14 pass；`node scripts/test-paper-trading-board.mjs` 7/7 pass
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs securities-fill-receipt-evidence`（2 条声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/securities-trading.yaml`、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate securities-fill-receipt-evidence --strict`

## Workflow follow-up

- 已用 `openspec archive securities-fill-receipt-evidence --yes` 归档到 `openspec/changes/archive/2026-12-28-securities-fill-receipt-evidence/`，并把 `specs/securities-fill-receipt-evidence/spec.md` 合并进 `openspec/specs/securities-fill-receipt-evidence/spec.md`；故事保持 draft，由 Tide gate/verdict 按证据判定是否 verified。