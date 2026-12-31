# ability-outcome-observability Specification

## Purpose
按版本观测 Ability spawn 执行结果与成本：记录 outcome、耗时、tokens、成本与轮次到派生执行记录，聚合到健康报告顶层与逐版本 outcomes 桶，并在窗口契约桶中提供窗口口径字段；接入运行时自动上报、HTTP、CLI 与 `#/abilities` 可见面。

## Requirements

### Requirement: 执行 outcome 持久化与严格校验

`ability_spawn_executions` SHALL 通过 `initSchema` 的 `PRAGMA table_info` 自动迁移新增 `outcome/duration_ms/tokens/cost_usd/turn_count/finished_at/error` 列；`store.recordSpawnOutcome(executionId, fields)` SHALL 仅接受 `success|failed|cancelled|unknown`，拒绝负数或非整数计数（`ABILITY_OUTCOME_INVALID` 400），未知执行返回 `ABILITY_EXECUTION_NOT_FOUND` 404。

#### Scenario: 非法 outcome 被拒绝且缺失指标保留 null

- **WHEN** 对已有 spawn 执行写入 success 并携带 tokens/costUsd，再写入非法 outcome、负 tokens、小数 turnCount，或对缺失执行写入 outcome，最后写入仅含 outcome 的 cancelled 记录
- **THEN** 合法写入成功；非法输入分别返回 400/404 对应错误码；仅含 outcome 的记录使 tokens/costUsd 观测计数保持原值而不增加，不伪造 0

### Requirement: 健康报告输出逐版本 outcomes 与窗口契约口径

`getAbilityHealth` SHALL 为顶层与每个版本输出 `outcomes` 桶：`{ total, withOutcome, success, failed, cancelled, unknown, successRate, failureRate, durationMs, tokens, costUsd, turns, lastAt }`，其中各数值指标为 `{ observed, total, avg, lastAt? }`（无观测时 avg 为 null）；逐版本 `contract` 桶 SHALL 增加 `windowOk/windowBlocked/windowViolations/windowOkRate/windowBlockedRate/windowViolationRate`，无窗口事件时比率为 null。

#### Scenario: 逐版本 outcome 与窗口契约聚合

- **WHEN** 某版本产生 success 与 failed 两条含 tokens/cost 的 outcome，以及窗口内一条成功和窗口外一条阻断契约事件
- **THEN** 顶层与版本 `outcomes` 返回 `withOutcome: 2`、`success: 1`、`failed: 1`、成功率/失败率 0.5、tokens/cost/耗时/轮次的 observed/total/avg 正确；`contract` 的合法窗口字段为 `window: 1`、`windowOk: 1`、`windowOkRate: 1`，无窗口事件版本的窗口比率为 null

### Requirement: 运行时自动上报与 HTTP/CLI/可见面

spawn 运行时（`facet/cli/work-session.mjs`）SHALL 在每个 transcript turn 结束时将可观测 usage/cost 累计并经 `recordAbilityExecutionOutcome` 写入执行 outcome：tokens 支持 `totalTokens/total_tokens/tokens` 或 input+output 求和，成本仅接受 USD 口径，缺失指标保持 null，且上报失败不得影响会话；`POST /api/abilities/executions/:id/outcome` SHALL 走 RBAC `executionOutcome`；`facet ability outcome <executionId>` SHALL 输出单行 JSON；`#/abilities` 版本健康行 SHALL 展示 outcome 成功率、样本与均值（有观测时）。

#### Scenario: 工作会话自动累计每轮观测值

- **WHEN** spawn 会话的第一轮返回 usage `{ inputTokens: 10, outputTokens: 5 }` 与 USD cost 0.01，第二轮返回 `{ totalTokens: 20 }` 与 CNY cost 且携带 error
- **THEN** 追踪器第二次上报 `{ turnCount: 2, tokens: 35, costUsd: 0.01, outcome: "failed" }`，CNY 成本被忽略；缺失 cost 的 spawn 会话执行记录的 `costUsd` 保持 null
