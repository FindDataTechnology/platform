# Proposal

## Why

tide 运行时已有完整的可观测数据（session budget 状态、budget refusal 记录、队列健康、看门狗阈值、fleet lane 状态），但**全部藏在内部模块**，tide CLI 只暴露波次/任务层面的状态。operator 想知道：
- 还能派几个 worker？（session budget free slots）
- 有没有被预算拒的任务？（budgetRefusals）
- 队列卡没卡、最老任务等了多久、有没有超预算？（queueHealth）
- 各 fleet lane 的 capacity 与 live count
只能翻日志或写探针。上百台机器规模下这是每轮运维必踩的盲区。

## What Changes

- 新增 `tide budget status [--json]`：暴露 `sessionBudgetStatus`（free live / perHourRemaining / childrenRemaining）与 `budgetRefusals` 最近 N 条
- `tide status --json` 新增字段：
  - `budgetRefusals`：conductor 最近一轮的拒绝记录（reason、live、openedInWindow、openedInWindow）
  - `queueHealth` 摘要：queued/running/oldestQueuedMs/overBudget/degraded/queuedExempt/superseded/droppedStale/stalledIgnitions
  - `fleetSummary`：每个 lane 的 waveId、capacity、live count、status
- 技能：tide-status 技能补 budget/queue/fleet 读法（哪条命令看什么、阈值是什么意思）

## Capabilities

### New Capabilities
- `tide-runtime-observability`: tide 运行时控制面的 CLI 暴露面——session budget 状态、拒绝记录、队列健康、fleet 概览，全部经 `tide budget status` 与 `tide status --json` 可查，技能面同步。

### Modified Capabilities

（无——底层数据 `sessionBudgetStatus`/`taskEngine.queueHealth`/`sessionBudgetLimits` 全在，只补 CLI 暴露与技能）

## Impact

- `scripts/tide.mjs`：新增 `budget status` 子命令；`status` 子命令扩展 `--json` 输出
- `lib/wave-ledger.js`：`sessionBudgetStatus` 已有；`budgetRefusals` 需从 conductor round 结果读（需在 conductor loop/ledger 持久化最近一轮的 refusals）
- `task-engine.js`：`queueHealth` 已有，需在 `tide status` 时调用（需引入 taskEngine 实例或只读波次的 tasks）
- `server/routes/misc.js`：fleet 摘要可复用 `/api/gateway/queue` 的聚合逻辑或重写轻量版
- 技能：tide-status 技能更新（并入 skills-alignment change 统一上，同 4.2/4.3 模式）