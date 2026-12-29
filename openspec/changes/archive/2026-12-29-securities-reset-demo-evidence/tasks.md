# Tasks: securities-reset-demo-evidence

## 1. 实现与故事证据载体

- [x] 1.1 `scripts/test-securities-trading-stories.mjs`：新增 `resetDemoAcc7()`（`us-sec-reset-demo.acc-sec-7`）探针并注册 `CHECKS`（demo.sample 同状态 → POST reset → 清空持仓/成交、现金/权益回 100000、对账/只读面同源、篡改具名拒绝、复位后可复用、未知账户 404）
- [x] 1.2 `lib/securities-fill-receipt.test.mjs`：补 demo.sample 同状态演示账户 `reset()` 单测（清空持仓与成交、现金/权益回初始值 100000、复位后序号回 1）
- [x] 1.3 `server/routes/securities-fill-receipts.test.js`：补真实 loopback HTTP reset 用例（HTTP 下单 → `POST /accounts/pt-trial/reset` → 摘要回初始态、旧回执 404 → 复位后重新下单入账）
- [x] 1.4 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`：按当前源码重生成 RBAC 宿主路由表，补入复位写路由 `securities-trading-paper-account-5efca0`（`--check` 通过）
- [x] 1.5 新增 `openspec/changes/securities-reset-demo-evidence/acceptance.yaml`（1 条 `command-succeeds` 声明 acc-sec-7）与 `specs/securities-reset-demo-evidence/spec.md`，并同步 `openspec/specs/securities-reset-demo-evidence/spec.md`
- [x] 1.6 新增 change 元数据与任务清单（`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`）
- [x] 1.7 `product-blueprints/securities-trading.yaml`：为 `us-sec-reset-demo` 登记 `links.changes: [securities-reset-demo-evidence]`，`version` 13→14、`updated` 置 2026-12-29 并追加 `history` v14（故事正文、acceptance 与 `status: draft` 不变）
- [x] 1.8 补全 `docs/tide/sprints/sprint-20261229-095739/pkt-025-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）

## 2. 验证

- [x] 2.1 `node scripts/test-securities-trading-stories.mjs --story us-sec-reset-demo --scenario acc-sec-7` → `pass`
- [x] 2.2 `node --test lib/securities-fill-receipt.test.mjs server/routes/securities-fill-receipts.test.js` → 35/35 pass
- [x] 2.3 `node scripts/test-securities-trading-stories.mjs --all` → 22/22 条 securities-trading 场景判据全部 `pass`（既有 21 条无回归）
- [x] 2.4 `node scripts/rbac-host-wire-gen.mjs --check` 与 `node --test test/rbac-host-wire.test.mjs` 通过
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs securities-reset-demo-evidence` → 1 scenario declaration(s) valid
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/securities-trading.yaml`、`openspec validate securities-reset-demo-evidence --type change --strict`、`--type spec --strict`、`node scripts/openspec-ensure-purpose.mjs --root . --change securities-reset-demo-evidence` 与 `git diff --check` 通过
- [x] 2.7 对象实例校验 `validateObjectDocument` → `status=present`（doc-change-summary@1.0.0 · review，errors=[]）

## Workflow follow-up

- 归档该 change 时确认 `specs/securities-reset-demo-evidence/spec.md` 已与 `openspec/specs/securities-reset-demo-evidence/spec.md` 同步（已同步落盘）；故事 status 保持 draft，由 Tide gate/证据链判定 verified。
- 后续若取得 `paper.finddatatech.cloud` 线上带日期的真实复位回执，再评估是否由 Tide 结算把 `us-sec-reset-demo` 升为 `verified`；当前不手改。
