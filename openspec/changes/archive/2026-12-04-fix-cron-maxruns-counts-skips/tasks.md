# Tasks

## 1. 跳过不计轮次

- [x] 1.1 `onIntervalFinished` 读取 `task.state`；`skipped` 轮不递增 `runs`。
- [x] 1.2 `completed` 只在计过数的一轮上判定（`capped && counted && runs >= maxRuns`）。
- [x] 1.3 interval 重新武装对 skipped 轮照常执行。

## 2. 验收

- [x] 2.1 `scripts/test-cron-maxruns-cron.mjs`：maxRuns:1 的任务先经历一次 skipped → runs 仍 0、status 仍 scheduled。
- [x] 2.2 随后真实跑一轮 → runs 1、status completed。
- [x] 2.3 既有 ①–⑤（cron/interval 计数、无 cap 不计数、legacy 不从 history 播种）全绿。
