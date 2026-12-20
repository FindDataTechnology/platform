# tide-runtime-observability Specification

## Purpose
tide 运行时控制面的所有关键指标（session budget 状态、拒绝记录、队列健康、fleet 概览）SHALL 经 `tide budget status` 与 `tide status --json` 一键可查，技能面同步讲清阈值与读法。

## Requirements

### Requirement: session budget 状态一键可查

`tide budget status [--json]` SHALL 返回：
- `free`：可用 live session 数（`maxLive - live`）
- `perHourRemaining`：本小时剩余可开 session 数
- `childrenRemaining`：当前父 session 剩余可派 child 数（`maxChildrenPerSession - children`）
- `limits`：当前生效的 `maxLive/maxNewPerHour/maxChildrenPerSession`（含 env 覆盖）
- `refusals`：最近一轮 conductor 的拒绝记录（每条含 `taskId, reason, live, openedInWindow`）

#### Scenario: operator 想知道还能派几个 worker
- **WHEN** 执行 `tide budget status --json`
- **THEN** `childrenRemaining > 0` 时可继续派，`=0` 时需等本 session 释放；`free` 决定能否开新 session

#### Scenario: 任务被静默拒而 operator 以为正常
- **WHEN** 存在 `budgetRefusals` 且 `reason: max-children-per-session`
- **THEN** `tide budget status --json` 的 `refusals` 含该拒绝，operator 一眼看到上限到位

### Requirement: tide status 暴露 queueHealth 与 fleet 概览

`tide status --json` 的每个 wave 对象 SHALL 新增：
- `queueHealth`：`{queued, running, oldestQueuedMs, overBudget, degraded, queuedExempt, superseded, droppedStale, stalledIgnitions}`（复用 `taskEngine.queueHealth`）
- `fleetSummary`：`{fleetId, capacity, liveCount, waveIds[]}`（按 fleetId 聚合的 lane 概览）
- `budgetRefusals`：最近一轮 conductor 的拒绝记录（同上）

#### Scenario: operator 想知道队列卡没卡
- **WHEN** 执行 `tide status --json` 且某 wave `degraded: true`
- **THEN** `queueHealth.oldestQueuedMs` 告诉最老任务等了多久，`overBudget > 0` 告诉有任务超预算，`degraded: true` 告诉整体降级

### Requirement: 技能面同步

tide-status 技能 SHALL 补 `tide budget status` 与 `tide status --json` 的 budget/queue/fleet 读法（阈值含义、常见异常模式）。

#### Scenario: operator 照技能文档排查 degraded
- **WHEN** 技能给出的示例命令 `tide status --json` 返回 `degraded: true`
- **THEN** 技能讲清 `oldestQueuedMs > 300000` 意味着看门狗即将介入，`overBudget` 非零意味着有任务超预算运行
