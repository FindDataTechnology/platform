# Tasks

## 1. 故事证据载体与最小实现

- [x] 1.1 `lib/securities-fill-receipt.js` 新增 `parseMarketOrderSentence(sentence)`（解析「买入 100 股 600519」/「卖出 100 股 600519」，兼容全角数字与无空格；非法句型 `INVALID_ORDER_SENTENCE`，与结构化字段冲突 `ORDER_CONFLICT`）；`PaperFillLedger` 支持可选 `quoteProvider`，`placeMarketOrder({ sentence, ... })` 缺 `price` 时取行情价/显式 fee（不默认 0），无行情抛 `FillReceiptError` code=`no_quote` 且账本/现金/持仓/成交不变；显式 `price` 的既有回执路径保持兼容
- [x] 1.2 `server/routes/securities-fill-receipts.js` 既有 `POST /api/securities-trading/paper/orders` 接受 `{ sentence }`，响应在 `receipt` 外返回 `fill`（同回执）、`position`（成交后该标的持仓 `symbol/quantity/avg_price`）与 `summary`；`no_quote` 映射 HTTP 409；只读端点不依赖行情仍返回 200；复用既有已注册路由与 RBAC 收编，不改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`
- [x] 1.3 `lib/securities-fill-receipt.test.mjs` 增补句型解析、一句话行情成交与持仓加权均价、结构化冲突/缺 fee、`no_quote` 状态不变单测；`server/routes/securities-fill-receipts.test.js` 增补一句话下单路由测试与真实 loopback HTTP 测试
- [x] 1.4 `scripts/test-securities-trading-stories.mjs` 新增 `us-sec-market-order.acc-sec-3` / `.acc-sec-4` 两条场景判据
- [x] 1.5 新增 `openspec/changes/securities-market-order-evidence/`（`.openspec.yaml`、`acceptance.yaml` 2 条 `command-succeeds` 声明、`proposal.md`、`tasks.md`、`tasks.yaml`、`specs/securities-market-order-evidence/spec.md`）并同步 `openspec/specs/securities-market-order-evidence/spec.md`
- [x] 1.6 `product-blueprints/securities-trading.yaml` 为 `us-sec-market-order` 登记 `links.changes: [securities-market-order-evidence]`（`status: draft` 保持不改），version 7 → 8，updated 2026-12-29，追加 history v8
- [x] 1.7 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-047-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node scripts/test-securities-trading-stories.mjs --story us-sec-market-order --scenario acc-sec-3` → `pass`（一句话「买入 100 股 600519」→ FILLED @12.5 fee 5，fill/position 即时返回 100 @ 12.5；再买 100 股 @13.5 → 持仓 200 @ 13、现金 97390；账户/成交/回执/对账一致）
- [x] 2.2 `node scripts/test-securities-trading-stories.mjs --story us-sec-market-order --scenario acc-sec-4` → `pass`（无实时行情下单返回 409 no_quote、无 receipt/fill、账本不变；只读账户/持仓/成交/回执/对账端点仍全部 200；无行情源默认账本同拒）
- [x] 2.3 `node --test lib/securities-fill-receipt.test.mjs server/routes/securities-fill-receipts.test.js` → `tests 20 / pass 20 / fail 0 / skipped 0`（含 4 条新增库测试 + 2 条新增路由测试，其中 1 条真实 loopback HTTP）
- [x] 2.4 `node scripts/test-securities-trading-stories.mjs --all` → 11/11 条 securities-trading 场景判据全部 `pass`（含既有账户摘要/确定性重放/成交回执/限价单场景未回归）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs securities-market-order-evidence` → `securities-market-order-evidence: 2 scenario declaration(s) valid`
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/securities-trading.yaml` → `OK — 11 story(ies), version 8`；`✔ strict 通过`；`openspec validate securities-market-order-evidence --type change --strict` 与 `--type spec --strict` 均 valid；`git diff --check` 通过
- [x] 2.7 缺口扫描确认 `us-sec-market-order` 不再出现在 story gap 候选（market-order hits=0），仅本 change 作为活跃待归档项出现

## Workflow follow-up

- 故事保持 draft，由 Tide gate/verdict 按本 change 的 `acceptance.yaml` 与实测证据判定是否 verified；归档时把 `specs/securities-market-order-evidence/spec.md` 合并进 `openspec/specs/securities-market-order-evidence/spec.md`（已同步落盘）。
- 后续改动 `lib/securities-fill-receipt.js`（`parseMarketOrderSentence` / `PaperFillLedger` 的 `quoteProvider` 与 `placeMarketOrder`）或 `server/routes/securities-fill-receipts.js` 后，重跑两条场景判据与 20 条单测确认口径未漂移。
- 本包复用既有 `POST /api/securities-trading/paper/orders` 路由与 RBAC 收编，未触碰上次自动落地 main 冲突的 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`。