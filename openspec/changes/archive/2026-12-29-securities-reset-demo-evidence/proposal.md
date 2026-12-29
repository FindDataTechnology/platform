---
lane: fix
stories:
  - us-sec-reset-demo
---

# Change: securities-reset-demo-evidence

## Stories

- `us-sec-reset-demo` — 试完一键复位，演示账户可复用（r-steward / securities-trading）。

## Why

`product-blueprints/securities-trading.yaml` 的 `us-sec-reset-demo`（「试完一键复位，演示账户可复用」，`status: draft`）要求：演示账户已有持仓与成交（与 `web/public/domains.json` 的 demo.sample 实录同状态）时，`POST /api/v1/accounts/{id}/reset`（仓内等价 REST 面 `POST /api/securities-trading/paper/accounts/:accountId/reset`）一键清空持仓与现金回初始值（acc-sec-7）；此前该场景只有 solve 文案声称 `demo_slice_mcp.py` 实测、`evidence.reset_ok=null` 无回执，蓝图无载体 change，无法判过。

当前基线（a20f6dae2d25 之后的集成分支）已由 `securities-reset-idempotent-evidence` 落了 `PaperFillLedger` 的 `demo` 标记、`reset()` / `reconcileAccountReset` 与 `POST /api/securities-trading/paper/accounts/:accountId/reset` 路由，但 `us-sec-reset-demo` 仍缺三样东西：① `scripts/test-securities-trading-stories.mjs` 没有 acc-sec-7 探针，场景无法复跑判过；② 复位写路由未被 `scripts/rbac-host-wire-gen.mjs` 收编进 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`，`node scripts/rbac-host-wire-gen.mjs --check` 报 2 个文件 STALE（`test/rbac-host-wire.test.mjs` 失败）；③ 没有本故事的 change 载体 / `acceptance.yaml` 场景声明 / 蓝图 `links.changes` 登记。

上次同故事候选曾进集成分支但自动落地 main 失败（与最新 main 在 `lib/rbac-host-routes.js`、`rbac/services/facet-host.json`、`server.js` 冲突）。本次基于当前基线重新完成并避开冲突面：不复用旧候选的 RBAC 大改（旧冲突来自全量重生成带入了其它包的路由），只按当前源码精确重生成当前已不一致的复位写路由 delta（`lib/rbac-host-routes.js` +1 行、`rbac/services/facet-host.json` +10/-1），不改 `server.js`，不改 `lib/securities-fill-receipt.js` / `server/routes/securities-fill-receipts.js` 的既有实现。

## What Changes

1. `scripts/test-securities-trading-stories.mjs`：
   - 新增 `resetDemoAcc7()`（`us-sec-reset-demo.acc-sec-7`）场景探针并注册到 `CHECKS`，同步文件头注释与用法行；
   - 探针按 `demo.sample` 真实回执构造同状态演示账户 `pt-trial`（`demo: true`，期初现金 100000、期初无持仓；2 笔无手续费买入喂成 现金 69884.16、权益 100000、持仓 `007355×7904 @3.81020243`、最近成交 `BUY 7894 @ 3.81` @ `2026-10-26T07:04:06Z`、`fills_count=2`，逐字段对表 demo.sample）→ `POST /api/securities-trading/paper/accounts/pt-trial/reset` → 断言复位回执（`schema=securities-account-reset/1`、`cleared={positions:1,fills:2,orders:2}`、`before` 逐字段一致、`after` 现金/权益 100000、持仓/成交清空、`reconciliation.ok=true`）、只读面同源回读（旧回执 404、对账 `NO_RECEIPTS`、拆解空账户）、`reconcileAccountReset` 篡改具名拒绝、复位后可复用（重新下单 `ord-pt-trial-000001`、现金 98995）与未知账户 404。
2. `lib/securities-fill-receipt.test.mjs`：新增一条单测（demo.sample 同状态演示账户 `reset()` 清空持仓与成交、现金/权益回初始值 100000、复位后序号从 1 重新起算）。
3. `server/routes/securities-fill-receipts.test.js`：新增一条真实 loopback HTTP 用例（HTTP 下单喂成 demo.sample 同状态 → `POST /accounts/pt-trial/reset` → 摘要回初始态、旧回执 404 → 复位后重新下单入账）。
4. `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`：由 `node scripts/rbac-host-wire-gen.mjs` 按当前源码精确重生成（仅补入复位写路由动作 `securities-trading-paper-account-5efca0` 到 `HOST_WRITE_ROUTE_TABLE`、facet-host `actions` 与 operator 角色；`--check` 通过）。
5. `openspec/changes/securities-reset-demo-evidence/*`：新增 `.openspec.yaml`、`proposal.md`、`acceptance.yaml`（1 条 `command-succeeds` 场景声明 acc-sec-7）、`tasks.md`、`tasks.yaml`、`specs/securities-reset-demo-evidence/spec.md`，并同步 `openspec/specs/securities-reset-demo-evidence/spec.md`。
6. `product-blueprints/securities-trading.yaml`：为 `us-sec-reset-demo` 登记 `links.changes: [securities-reset-demo-evidence]`，`version` 13→14、`updated` 置 2026-12-29 并追加 `history` v14；不改故事正文、acceptance 文本与 `status: draft`。
7. `docs/tide/sprints/sprint-20261229-095739/pkt-025-change-summary/instance.json`：按 doc-change-summary@1.0.0 补全对象实例并置 `status=review`。

## 判据口径

- `acc-sec-7`：Given 演示账户 `pt-trial`（`demo: true`，`startingCash=100000`，期初无持仓）已有与 `demo.sample`（`paper.finddatatech.cloud API · pt-trial`，2026-11-30）同状态的持仓与成交：现金 `69884.16`、权益 `100000`、`open_positions=1`、`positions=[{007355, 7904, 3.81020243}]`、`last_fill={007355 BUY 7894 @ 3.81, ts 2026-10-26T07:04:06Z}`、`fills_count=2`；When `POST /api/securities-trading/paper/accounts/pt-trial/reset` `{ts:"2026-12-29T01:00:00Z"}`；Then HTTP 200 `ok=true`、`schema=securities-account-reset/1`、`account_id=pt-trial`、`cleared={positions:1,fills:2,orders:2}`、`before` 等于复位前摘要；`after.account{id pt-trial, currency USD, cash_balance 100000, equity 100000, open_positions 0}`、`positions=[]`、`last_fill=null`、`fills_count=0`、`reconciliation.ok=true`；只读面回读同源（摘要=after、成交空、旧回执 `demo-seed-2` 404、对账 `NO_RECEIPTS` 且 `cash.actual=100000`、拆解空账户且 `reconciliation.ok=true`）；篡改复位后摘要（现金/持仓回退）被 `reconcileAccountReset` 具名报 `RESET_CASH_MISMATCH` / `RESET_POSITIONS_MISMATCH`；复位后可复用：重新买入 100 股 @10 fee 5 → 自动订单号 `ord-pt-trial-000001`、现金 `98995`、`fills_count=1`；未知账户复位 404 `ACCOUNT_NOT_FOUND`。
- 直接相关测试：`node --test lib/securities-fill-receipt.test.mjs server/routes/securities-fill-receipts.test.js`（含真实 loopback HTTP reset）、`node scripts/rbac-host-wire-gen.mjs --check`。

## Non-goals

- 不接 `paper.finddatatech.cloud` 线上模拟盘服务，不伪造带日期的线上真实复位回执，不改 `web/public/domains.json` 的 `evidence.reset_ok=null`，不把 `us-sec-reset-demo` 改成 `verified`；
- 不重新实现 `reset()` / 复位路由（已在基线由 `securities-reset-idempotent-evidence` 落入），不改 `lib/securities-fill-receipt.js` / `server/routes/securities-fill-receipts.js` / `server.js`；
- 不改 `lib/securities-limit-order.js` 的独立限价单账本（限价挂单/冻结不在本复位对象内）；
- 不改 `product-blueprints/securities-trading.yaml` 的故事正文、acceptance 文本、`status` 或历史归档条目（仅登记 `links.changes` 与版本/历史追加）。

## Impact

- 代码/测试：`scripts/test-securities-trading-stories.mjs`、`lib/securities-fill-receipt.test.mjs`、`server/routes/securities-fill-receipts.test.js`、`lib/rbac-host-routes.js`、`rbac/services/facet-host.json`。
- 规格/文档：`openspec/changes/securities-reset-demo-evidence/*`、`openspec/specs/securities-reset-demo-evidence/spec.md`、`product-blueprints/securities-trading.yaml`、`docs/tide/sprints/sprint-20261229-095739/pkt-025-change-summary/instance.json`。
- 无新增运行时依赖。
