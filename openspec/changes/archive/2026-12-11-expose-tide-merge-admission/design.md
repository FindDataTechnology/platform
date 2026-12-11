# Design

## Context

- `server/tide-task-plan.js:394` `mergeGateFor({changeId, tasks, reviews, recordEvent})` 已实现判据，`recordEvent` 注入第 434-441 行：target=第一条 implement 卡，写 `task.merge_admission`。
- `scripts/tide.mjs` 是 tide CLI 主模块（`facet tide` → 它）；`TIDE_COMMANDS` 数组（:51）列全部子命令；ledger 经 `ledger.listTaskLedger(waveId)` 读任务、`ledger.listReviews(waveId, {changeId})` 读审核、`ledger.listWaves()` 列波次。
- `recordTaskEvent(taskId, kind, {detail})` 是台账事件写入口（`lib/wave-ledger.js`），kind 是自由字符串。

## Decision

`admit` 纯读面：找含该 change 任务行的最近波次 → 拉 tasks + reviews → `mergeGateFor` → 打印 + 写事件。事件写用 `recordTaskEvent`（`mergeGateFor` 的 `recordEvent` 回调注入）。

## Risks

- 低：不碰 done/合并语义；事件 kind 新增只是词表扩张。
