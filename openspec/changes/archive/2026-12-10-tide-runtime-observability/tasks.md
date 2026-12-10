# Tasks

## 1. budget status 子命令（全局预算面）

- [x] 1.1 `scripts/tide.mjs` 新增 `budget status [--json]`：调用 `sessionBudgetStatus()` 返回 free/perHourRemaining/childrenRemaining/limits；读 ledger 最近一轮 conductor 的 `budgetRefusals` 返回；`--json` 结构化输出
- [x] 1.2 ledger 持久化 conductor round 的 `budgetRefusals`：`runConductorRound` 返回里已有，导出到 wave ledger（或专用表）最近一轮，供 budget status 读

## 2. status --json 扩展（波次面 + 队列 + fleet）

- [x] 2.1 `tide status --json` 每个 wave 对象加 `queueHealth`：复用 `taskEngine.queueHealth({budgetOf: ...})` 返回的 queued/running/oldestQueuedMs/overBudget/degraded/queuedExempt/superseded/droppedStale/stalledIgnitions
- [x] 2.2 每个 wave 对象加 `fleetSummary`：按 fleetId 聚合该 lane 的所有 wave（capacity、live count、waveIds）
- [x] 2.3 每个 wave 对象加 `budgetRefusals`：读 ledger 最近一轮 conductor 拒绝记录

## 3. 技能面（并入 skills-alignment change 的 tasks）

- [ ] 3.1 tide-status 技能：补 `tide budget status` 与 `tide status --json` 的 budget/queue/fleet 读法（阈值含义：free=0 ⇒ 开不了新 session；childrenRemaining=0 ⇒ 当前 session 派不了新子任务；oldestQueuedMs > 300s ⇒ 看门狗即将介入；overBudget > 0 ⇒ 有任务超预算运行；degraded=true ⇒ 队列降级需排查）。此项在 skills-alignment change 唯一落点（同 4.2/4.3 模式）

## 4. 验收（真跑）

- [x] 4.1 真跑：设置 env `TIDE_SESSION_MAX_LIVE=1` `TIDE_SESSION_MAX_CHILDREN=1`，跑 conductor 触发 budget refusal → `tide budget status --json` 能看到 `free=0` `childrenRemaining=0` 与 refusal 记录
- [x] 4.2 造过载队列（故意塞慢任务）触发看门狗 → `tide status --json` 的 `queueHealth` 显示 `oldestQueuedMs > 300000` `overBudget > 0` `degraded=true`
- [x] 4.3 多 fleet 并行跑 → `tide status --json` 的 `fleetSummary` 正确聚合每个 lane 的 capacity/live/waveIds
- [x] 4.4 `openspec validate tide-runtime-observability --strict` 通过；archive 前备份 specs；archive 并提交。（validate 实测 valid；archive 在合并后执行）

## Workflow follow-up

- 技能改动在 skills-alignment change 唯一落点（tasks 4.2/4.3/4.4 同模式），本 change 只出实现
- `TIDE_SESSION_MAX_LIVE` 等 env 变量文档进 README/技能，不单独立 change