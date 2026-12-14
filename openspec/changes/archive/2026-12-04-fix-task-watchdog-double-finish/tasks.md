# Tasks

## 1. 幂等门

- [x] 1.1 `finishExecution` 只接受 `running` / `queued` 状态的记录；非两者直接返回，不写 history、不翻转状态、不跑 `onFinished`。
- [x] 1.2 迟到的回合结算因此被忽略，状态保持看门狗写下的 failed。

## 2. 看门狗 abort 回合

- [x] 2.1 `initTaskEngine` 接受 `abortTurn(id, reason)` 注入并保存。
- [x] 2.2 看门狗到点先 `abortTurn`，再在记录仍 running 时兜底 `finishExecution`。
- [x] 2.3 `cron.js` 透传 `abortTurn` 到引擎；`server.js` 绑定到 `ctx.abortCronJobTurn`。
- [x] 2.4 `server/cron-runner.js` 按 task id 发布当前轮的 abort（collector 的 abort 表按轮换 child session 键存）。

## 3. 验收

- [x] 3.1 `scripts/test-queue-watchdog.mjs`：迟到回合返回后仍 failed、history 不增、`onFinished` 只跑一次。
- [x] 3.2 `scripts/test-queue-watchdog.mjs`：看门狗以 task id abort 恰好一次，原因含 `queue watchdog`。
- [x] 3.3 负例：预算内正常结算不受影响；`QUEUE_WATCHDOG_MS=0` 仍禁用。
- [x] 3.4 既有 `test-task-engine.mjs` / 看门狗用例全绿。
