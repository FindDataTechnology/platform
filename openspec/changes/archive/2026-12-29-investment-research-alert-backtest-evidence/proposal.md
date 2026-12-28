---
stories:
  - us-inv-alert-backtest
---

# Change: investment-research-alert-backtest-evidence

## Why

`product-blueprints/investment-research.yaml` 的 `us-inv-alert-backtest`（告警规则可先回放历史再启用）已由前序工作包（pkt-021，commit 043015e927）落地实现：

- `lib/investment-alert-backtest.js`：纯只读回放库（`AlertHistoryArchive` / `normalizeRule` / `normalizeRange` / `missingIntervals` / `coverageReport` / `replayAlertRule`）；
- `server/routes/investment-alert-backtest.js` + `server.js` 接线：`POST /api/investment-research/alert-history`、`/alert-history/remove-range`、`/alert-history/cleanup`、`POST /api/investment-research/alert-backtest`、`/alert-backtest/coverage`、`GET /api/investment-research/alert-history`；
- `lib/investment-alert-backtest.test.mjs` / `server/routes/investment-alert-backtest.test.js`（12 条，含真实 loopback HTTP 端到端回放）；
- `scripts/test-investment-research-stories.mjs` 已带 `us-inv-alert-backtest.acc-inv-bt-1` / `.acc-inv-bt-2` 判据。

但蓝图里 `us-inv-alert-backtest` 仍是 `draft`、`links.changes` 为空、没有承载它的 change 与 `acceptance.yaml` 场景声明——实时缺口扫描仍把它判为 gap（`linked changes: (none)`、`acceptance 2 条` 无载体），故事无法沿证据链结算。本 change 只补齐故事证据载体与带日期真跑回执，不改已经生效的回放实现，也不把故事状态手改成 `verified`（保持 `draft`，由 Tide gate/verdict 按证据判定）。

## What Changes

1. 新增 `scripts/capture-investment-research-alert-backtest.mjs`：起真实 loopback HTTP 路由（真实 `registerInvestmentAlertBacktestRoutes` + 真实 `AlertHistoryArchive`），经 REST 写入 2026-01-01..2026-01-10 固定日观测（10,11,12,15,13,9,12,16,18,11）→ 回放 gt 13 → 触发 3 次（01-04=15、01-08=16、01-09=18）→ 删除 2026-01-05..2026-01-07（3 天）模拟历史缺口 → 覆盖检查与再次回放（报缺失区间、标注「基于不完整数据」），写出带日期回执 `openspec/changes/investment-research-alert-backtest-evidence/receipts/alert-backtest-2026-12-29.json`；全程 `notifications_sent=0`、注入的 notify/deliver 回调 0 次、回放库无 import 且不引用通知/投递模块。
2. 增强 `scripts/test-investment-research-stories.mjs` 的 `us-inv-alert-backtest.acc-inv-bt-1` / `.acc-inv-bt-2` 判据：
   - 读取带日期回执做结构断言（回执日期、完整回放触发次数/时点/摘要/无通知、缺数据回放缺失区间/不完整标注/`complete=false`、缺口删除 3 条、无通知回调、回放库 import 数 0）；
   - 对回执做负例自证（去日期/改日期、改时点、清空摘要、通知数改 1、通知回调改 1、import 数改 1、complete 改 true、去掉不完整标注、抹掉缺失区间、缺口 removed 改 0 均判红）；
   - 用回执里的真实输入经**真实 loopback HTTP 路由**复跑真实 `lib/investment-alert-backtest.js` + 路由，与回执双路径一致；
   - 回执路径兼容 `openspec/changes/investment-research-alert-backtest-evidence/` 与归档路径。
3. 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`specs/investment-research-alert-backtest-evidence/spec.md` 规格增量、`proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`。
4. 在 `product-blueprints/investment-research.yaml` 的 `us-inv-alert-backtest` 登记 `links.changes: [investment-research-alert-backtest-evidence]`，version 9→10，追加 history v10；故事正文、acceptance 文本与 `status: draft` 均保持不变。

## 判据口径

- `acc-inv-bt-1`：Given 一条新告警规则（`000001_close`/`astock` gt 13）与 2026-01-01..2026-01-10 的 10 个日观测；When 经真实 loopback HTTP `POST /api/investment-research/alert-backtest` 回放该区间；Then HTTP 200 返回 `trigger_count=3`、触发时点 01-04 / 01-08 / 01-09 与逐条内容摘要，`notifications_sent=0`、`notifications=[]`、注入的通知回调 0 次、回放库无 import 且不引用通知/投递模块。
- `acc-inv-bt-2`：Given 历史区间 2026-01-05..2026-01-07 数据缺失（`remove-range` 删 3 条）；When 回放同一区间；Then HTTP 200 明确报 `missing[]` 与 `missing_summary` 缺失区间，`complete=false`/`data_complete=false`，`count_note=基于不完整数据`、`trigger_count_label=3（基于不完整数据）`（`summary` 同口径），不冒充完整回放。
- 声明与双侧登记：`node scripts/check-story-acceptance-decl.mjs investment-research-alert-backtest-evidence` 2 条场景声明 valid；蓝图 `us-inv-alert-backtest.links.changes` 含本 change 且 `status` 仍为 `draft`。

## Non-goals

- 不改已有回放实现 `lib/investment-alert-backtest.js` / `server/routes/investment-alert-backtest.js` 与 `server.js` 接线；
- 不改 `product-blueprints/investment-research.yaml` 的故事正文与 acceptance 文本，不把 `us-inv-alert-backtest.status` 手改成 `verified`（保持 `draft`）；
- 不修改历史归档或 `openspec/specs` 主规格（归档/合入由 Tide closeout 执行）；
- 不接外部通知/投递路径，不产生真实告警通知；不触网、不依赖外部服务或凭据（回放是对仓内历史观测档案的纯只读模拟）。

## Impact

- 文档：`product-blueprints/investment-research.yaml`（仅 `links.changes` + history v10 + version 10）、`openspec/changes/investment-research-alert-backtest-evidence/*`、`docs/tide/sprints/sprint-20261229-032154/pkt-067-change-summary/instance.json`。
- 测试/脚本：`scripts/capture-investment-research-alert-backtest.mjs`、`scripts/test-investment-research-stories.mjs`（仅 alert-backtest 判据段）。无新增运行时依赖。