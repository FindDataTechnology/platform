# Tasks: securities-reset-idempotent-evidence

## 1. 实现与故事证据载体

- [x] 1.1 `lib/securities-fill-receipt.js`：新增 `ACCOUNT_RESET_SCHEMA`、`reconcileAccountReset`，`PaperFillLedger` 增加 `demo` 标记（非布尔抛 `INVALID_DEMO`）、`#restoreInitialState()` 与幂等 `reset(options)`（非演示账户抛 `RESET_NOT_ALLOWED`，清零持仓/成交/订单与序号、现金与期初持仓重建单份并返回复位回执与对账），`defaultPaperFillLedger` 以 `demo: true` 构造
- [x] 1.2 `server/routes/securities-fill-receipts.js`：新增 `POST /api/securities-trading/paper/accounts/:accountId/reset` 路由与 403 `RESET_NOT_ALLOWED` 错误映射（未知账户 404、坏时间戳 400），路由仍由已注册的 `registerSecuritiesFillReceiptRoutes` 挂载，不改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`
- [x] 1.3 `lib/securities-fill-receipt.test.mjs` 与 `server/routes/securities-fill-receipts.test.js`：补 Demo 账户两次复位幂等、非演示账户被拒且账本不变、坏入参/坏时间戳、`reconcileAccountReset` 漂移具名报错与 REST 错误映射用例，并更新既有 loopback HTTP 用例的路由条数断言
- [x] 1.4 `scripts/test-securities-trading-stories.mjs`：新增并注册 `resetIdempotentAcc1`（`acc-sec-ri-1`）与 `resetNonDemoAcc2`（`acc-sec-ri-2`）两条场景探针
- [x] 1.5 新增 `openspec/changes/securities-reset-idempotent-evidence/acceptance.yaml`（2 条 `command-succeeds` 声明）与 `specs/securities-reset-idempotent-evidence/spec.md`，并同步 `openspec/specs/securities-reset-idempotent-evidence/spec.md`
- [x] 1.6 新增 change 元数据与任务清单（`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`）
- [x] 1.7 `product-blueprints/securities-trading.yaml`：为 `us-sec-reset-idempotent` 登记 `links.changes: [securities-reset-idempotent-evidence]`，`version` 12→13、`updated` 置 2026-12-29 并追加 `history` v13（故事正文、acceptance 与 `status: draft` 不变）
- [x] 1.8 补全 `docs/tide/sprints/sprint-20261229-092128/pkt-026-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）

## 2. 验证

- [x] 2.1 `node scripts/test-securities-trading-stories.mjs --story us-sec-reset-idempotent --scenario acc-sec-ri-1` 与 `--scenario acc-sec-ri-2` → 两条均 `pass`
- [x] 2.2 `node --test lib/securities-fill-receipt.test.mjs server/routes/securities-fill-receipts.test.js` → 33/33 pass
- [x] 2.3 `node scripts/test-securities-trading-stories.mjs --all` → 21/21 条 securities-trading 场景判据全部 `pass`（既有 19 条无回归）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs securities-reset-idempotent-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/securities-trading.yaml`、`openspec validate securities-reset-idempotent-evidence --type change --strict`、`--type spec --strict`、`node scripts/openspec-ensure-purpose.mjs --root . --change securities-reset-idempotent-evidence` 与 `git diff --check` 通过
- [x] 2.6 对象实例校验 `validateObjectDocument` → `status=present`（doc-change-summary@1.0.0 · review，errors=[]）

## Workflow follow-up

- 归档该 change 时确认 `specs/securities-reset-idempotent-evidence/spec.md` 已与 `openspec/specs/securities-reset-idempotent-evidence/spec.md` 同步（已同步落盘）；故事 status 保持 draft，由 Tide gate/证据链判定 verified。
- 后续若取得 `paper.finddatatech.cloud` 线上带日期的真实复位回执，再评估是否由 Tide 结算把 `us-sec-reset-idempotent` 升为 `verified`；当前不手改。