# fix-cron-maxruns-counts-skips

## Why

`cron.js` 的 `onIntervalFinished` 在每轮结束后无条件 `runs += 1`。它不知道这一轮是否真的跑过：队列陈旧、点火停摆、运行时未就绪都会以 `state: "skipped"` 结算。于是一个 `maxRuns: 1` 的任务，若唯一的点火被 skip，就立刻 `completed` 并取消定时器——它本该跑的那一轮永远不会跑。

## What Changes

- `onIntervalFinished` 只在 `task.state !== "skipped"` 时递增 `runs`，并且只有计过数的一轮才可能触发 `completed`。
- interval 的重新武装保持原样（skipped 的 interval 轮仍要重新 arm，否则定时器同样丢失）。

## Impact

- `cron.js`（计数/退休分支）。
- 回归：`scripts/test-cron-maxruns-cron.mjs` 新增「skipped 不计 runs、不退休，随后真实一轮仍计数并退休」。
