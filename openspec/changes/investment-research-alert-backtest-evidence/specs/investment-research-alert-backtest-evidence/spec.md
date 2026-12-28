# Delta for investment-research-alert-backtest-evidence

## Purpose

锁定 investment-research 故事 `us-inv-alert-backtest`（告警规则可先回放历史再启用）的两条验收场景口径与可复跑证据边界：以 `lib/investment-alert-backtest.js` 的纯只读回放库与 `server/routes/investment-alert-backtest.js` 的真实 REST 面为验收对象，以 2026-12-29 经真实 loopback HTTP 路由生成的带日期回执（完整回放触发 3 次、缺数据回放明报缺失区间并标注「基于不完整数据」、全程零通知）为判据；故事 `status` 保持 `draft`，不手改 `verified`。

## ADDED Requirements

### Requirement: 告警规则历史回放返回触发次数、每次时点与内容摘要，且不产生真实告警通知

`POST /api/investment-research/alert-backtest` SHALL 对给定告警规则与历史区间回放，返回 `trigger_count`、逐条 `triggers[]`（含触发时点 `ts`/`date`、观测值、阈值与内容 `summary`）；回放 MUST 为纯只读模拟：`notifications_sent=0`、`notifications=[]`，模块不 import 任何通知/投递/账本路径，注入的 notify/deliver 回调 MUST 不被调用。

#### Scenario: 完整区间回放返回触发时点与内容摘要且零通知（acc-inv-bt-1）

- **GIVEN** 一条新告警规则（`000001_close`/`astock`，`gt 13`）与 2026-01-01..2026-01-10 的 10 个日观测（10,11,12,15,13,9,12,16,18,11）
- **WHEN** 经真实 loopback HTTP `POST /api/investment-research/alert-backtest` 回放该区间
- **THEN** 退出 0；HTTP 200 返回 `trigger_count=3`，触发时点 2026-01-04T00:00:00.000Z / 2026-01-08T00:00:00.000Z / 2026-01-09T00:00:00.000Z（值 15/16/18），逐条带内容摘要；`notifications_sent=0`、`notifications=[]`、notify/deliver 回调 0 次、回放库 import 数 0 且不引用通知/投递模块；回执与负例（去日期/改时点/清空摘要/通知数改 1/回调数改 1/import 数改 1）均按判据校验（负例必判红）

### Requirement: 历史区间缺数据时明确报缺失区间并把触发次数标注为「基于不完整数据」

历史区间存在缺失日时 `POST /api/investment-research/alert-backtest` SHALL 仍按现有数据回放但 `complete=false`/`data_complete=false`，`missing[]` MUST 逐段列出缺失区间（`from`/`to`/`missing_days`）并给 `missing_summary` 明报；`count_note` 与 `trigger_count_label`（含 `summary` 同口径）MUST 注明「基于不完整数据」，不得冒充完整回放。

#### Scenario: 删除 3 天历史后回放明报缺失区间并标注不完整（acc-inv-bt-2）

- **GIVEN** 同一历史档案已摄入 2026-01-01..2026-01-10，后经 `POST /api/investment-research/alert-history/remove-range` 删除 2026-01-05..2026-01-07（3 天）模拟历史缺口
- **WHEN** 回放同一区间（`gt 13`，2026-01-01..2026-01-10）
- **THEN** 退出 0；HTTP 200 返回 `complete=false`/`data_complete=false`、`missing` 列出 2026-01-05T00:00:00.000Z ~ 2026-01-07T00:00:00.000Z（`missing_days=3`）、`missing_summary` 明报「历史区间数据缺失」并含 2026-01-05；`trigger_count=3`、`count_note=基于不完整数据`、`trigger_count_label=3（基于不完整数据）`、`summary.trigger_count_label` 同口径；回执与负例（去日期/complete 改 true/去掉标注/抹掉缺失区间/缺口 removed 改 0）按判据校验（负例必判红）

### Requirement: 场景声明、带日期回执与蓝图双侧登记为唯一证据载体

`openspec/changes/investment-research-alert-backtest-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向 `scripts/test-investment-research-stories.mjs` 可复跑判据；回执 `receipts/alert-backtest-2026-12-29.json` MUST 带 2026-12-29 日期且来自真实 loopback HTTP 路由；蓝图 `us-inv-alert-backtest.links.changes` MUST 登记本 change 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs investment-research-alert-backtest-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` 与 `openspec validate investment-research-alert-backtest-evidence --strict`
- **THEN** 退出 0：2 条场景声明 valid；蓝图 `us-inv-alert-backtest.links.changes` 含 `investment-research-alert-backtest-evidence` 且 `status` 仍为 `draft`；规格校验 valid