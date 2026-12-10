# Design

## Context

底层数据全在：
- `sessionBudgetStatus()`（lib/wave-ledger.js:762）返回 free/perHourRemaining/childrenRemaining/limits
- `taskEngine.queueHealth()`（task-engine.js:2607）返回完整队列健康指标
- `budgetRefusals` 在 conductor round 结果里（tide-conductor.js:143），需在 ledger 持久化最近一轮
- fleet 概览可从 wave ledger 聚合（每个 wave 已有 fleetId/capacity）

缺的只是 CLI 暴露与技能同步。

## Goals / Non-Goals

**Goals**
- `tide budget status` 一键拿全套 budget 状态
- `tide status --json` 把 queueHealth/fleet/budgetRefusals 落 JSON
- 技能面同步阈值与读法

**Non-Goals**
- 不改 budget/queue/fleet 的核心逻辑（阈值、算法不动）
- 不加后台轮询/告警（那是 probe 面的事，本 change 只补「可查」）
- 不合并 `budget status` 到 `status`（语义不同：budget 是全局预算面，status 是波次面）

## Decisions

**D1：`budget status` 独立子命令，不挂在 `status` 下。** 预算是全局资源面，status 是波次面；独立命令让技能触发面更精准（`tide budget status` vs `tide status`）。

**D2：budgetRefusals 落 ledger 最近一轮。** conductor loop 每轮结束把 `budgetRefusals` 写入 wave ledger（或专门表），`tide budget status` 读最近一条。避免 conductor 重启丢失、只在内存。

**D3：queueHealth 复用 taskEngine 实例。** `tide status` 需要一个 taskEngine 实例来调 `queueHealth()`；driver 侧有现成实例，status 子命令可复用或按需 new 一个（只读、无副作用）。

**D4：fleetSummary 聚合 wave ledger。** 现有 wave 已有 fleetId/capacity，按 fleetId 分组、数 live count（open wave 的 running/queued 任务数），不需新存储。

**D5：阈值随 env 透出。** `tide budget status` 返回的 `limits` 直接读 `sessionBudgetLimits()`，env 覆盖自动生效；技能只讲默认值与 env 名。

## Risks / Trade-offs

- [status 调用 queueHealth 需要 taskEngine 实例] → driver 侧现成，status 只读可 new 一个（只读、不启动 drain）；若内存压力大可只读 ledger 近似估算（但精度差，先做完整版）
- [budgetRefusals 只记 conductor 轮，driver 手动 dispatch 不记] → driver 跑时无 budget 检查（driver 只受 `--limit` 控），本 change 只暴露 conductor 的拒绝；若需 driver 面也可后续加

## Migration Plan

1. ledger 加 `budgetRefusals` 持久化（conductor loop 写）
2. `tide.mjs` 加 `budget status` 子命令 + `status` 扩展 JSON
3. 技能：tide-status 补 budget/queue/fleet 读法（并入 skills-alignment change）
4. 收口：validate → archive

## Open Questions

无。