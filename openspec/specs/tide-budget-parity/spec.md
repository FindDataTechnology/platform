# tide-budget-parity Specification

## Purpose
定义 tide 两条派发路径（conductor 与 run-backlog/`tide dispatch`）对同一份 session 预算的一致消费：admit/close 接线、拒绝语义一致、对齐闸含语义断言，使 budget 读面首次反映真实全量并发。

## Requirements

### Requirement: run-backlog 派发前消费预算

`tide dispatch`（`scripts/tide-run-backlog.mjs`）在派发每个任务前 SHALL 调用 `admitSession`，参数含 `taskId`、`agent`（解析出的 harness 名）、per-harness 与 total ceilings、以及 `sessionBudgetLimits()`；任务进入终态或本轮收尾时 SHALL 调用 `closeSession`。conductor 路径的既有接线 MUST NOT 被改动。

#### Scenario: 派发计数入预算表

- **WHEN** run-backlog 派发一条任务且 admit 通过
- **THEN** `session_budget` 出现该 task 的 open 行；任务收尾后该行 closed

#### Scenario: 与 conductor 共用同一谓词

- **WHEN** conductor 与 run-backlog 同时运行
- **THEN** `tide budget status` 的 `live` 等于两条路径的在跑会话总数（同一张表的同一 predicates）

### Requirement: 拒绝语义与 conductor 一致

admit 被拒时，任务 SHALL 留在 `offered`（不丢、不转 blocked、不静默跳过）；拒绝 SHALL 记录进 `session_budget_refusals`（既有机制）；本轮报告 SHALL 逐条给出拒绝原因（如 `max-live-sessions` / `max-harness-sessions` / `max-new-per-hour`）。

#### Scenario: 超限拒绝留队列

- **WHEN** `--limit 4` 但 maxLive=3，派发第 4 条
- **THEN** 第 4 条留 offered；`session_budget_refusals` 出现该 task 与原因；报告行含原因

#### Scenario: 拒绝不污染终态

- **WHEN** 某条被预算拒绝
- **THEN** 其 status 为 offered；MUST NOT 记 blocked/failed

### Requirement: 对齐闸含语义断言

`scripts/verify-fleet-capacity-alignment.mjs` SHALL 在既有数字比对之外，断言 `scripts/tide-run-backlog.mjs` 源码存在 `admitSession` 调用——数字对齐但接线被删时闸 SHOULD 红。

#### Scenario: 删接线即红

- **WHEN** 有人从 run-backlog 移除 admitSession 调用（不动数字）
- **THEN** 对齐闸非零退出并指名缺失的接线

#### Scenario: 正常态保持绿

- **WHEN** 数字与接线都在
- **THEN** 闸退出 0

### Requirement: 测试可注入宽松预算

run-backlog 的 admit 接线 SHALL 可注入（limits/ledger 依赖注入），使测试夹具可用宽松预算运行；MUST NOT 硬编码 `sessionBudgetLimits()` 的现实默认值使既有测试因预算拒绝而大面积红。

#### Scenario: 既有测试不受预算影响

- **WHEN** 既有 run-backlog 测试夹具运行
- **THEN** 注入的宽松 limits 下全部通过；无因 maxLive 拒绝的新红

#### Scenario: 拒绝测试用窄预算

- **WHEN** 拒绝路径测试构造 maxLive=3 的注入
- **THEN** 第 4 条被拒且留 offered

### Requirement: cancel 关 budget 行

（协作要求）任务被取消时，若其存在 open 的 `session_budget` 行，取消路径 SHALL 一并 `closeSession`——预算行 MUST NOT 因取消而泄漏。本要求以 tide-task-cancel 落地批次对接，实施时按 task 勾选。

#### Scenario: 取消不泄漏预算

- **WHEN** 取消一条 running 任务（有 open budget 行）
- **THEN** 该行 closed；`tide budget status` 的 live 减一
