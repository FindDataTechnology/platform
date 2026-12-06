# fix-task-watchdog-double-finish

## Why

串行队列的看门狗（`task-engine.js` 的 `runQueuedExecutionWithWatchdog`）只做了一件事：到点调用 `finishExecution` 把任务标成 failed。它没有 abort 那一回合。回合自己迟到的结算随后再次调用 `finishExecution`，而 `finishExecution` 没有幂等门，于是同一轮执行被结算两次：

- 两条 history 行；状态从 failed 回跳到 done；
- 所有 `onFinished` 订阅者跑两遍：`maxRuns` 多计一轮、委派汇总被重复武装；
- worker 车道已有「先 abort 回合、sweep 再结算」的两步，主链只有一半。

## What Changes

- `finishExecution` 增加幂等门：只有仍处于 `running`（回合自身）或 `queued`（开跑前的 skip 路径）的记录可以被结算，重复/迟到的结算直接忽略。
- 看门狗在结算前先 abort 该回合并发：`initTaskEngine` 新增 `abortTurn` 注入；`cron.js` 透传；`server.js` 接到 `ctx.abortCronJobTurn`；`server/cron-runner.js` 以 task id 发布本轮的 abort（collector 的 abort 表按轮换后的 child session 键存，引擎不知道那个 id）。abort 后若记录仍 running 才由看门狗兜底结算。

## Impact

- `task-engine.js`、`cron.js`、`server.js`、`server/cron-runner.js`。
- worker-pool 自己的看门狗路径不变（它本来就有 abort）。
- 回归：`scripts/test-queue-watchdog.mjs` 新增「迟到回合不二次结算」「看门狗确实 abort」两例；既有看门狗/引擎测试全绿。
