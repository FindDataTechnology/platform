# Tasks

## 1. 传 claimRef

- [x] 1.1 `server/worker-slots.js:383-388`：`ctx.runWorkbench.acquire(task, { ...ledgerTurn 的 claimRef/同作用域 handle })`，不再只传 `{fleetId, memberId}`。验证：`run-workbench-host` 的 `ref` 取 claimRef 而非 task.id，同一 task 下一轮不复用同名目录。
- [x] 1.2 与主链 `cron-runner.js:2689` 同口径。

## 2. cwd 切换复核

- [x] 2.1 `worker-slots.js` 的 `restart({cwd})` 后复核 `worker.bridge.getCwd() === workbench.cwd`；不等则 settle interrupted（复用失败收口），不继续。验证：注入 restart 失败 → 本轮 interrupted，不在共享 cwd 产出副作用。
- [x] 2.2 E28 门增加 cwd 校验（当前只判 isReady/isRestarting）。

## 3. 测试与验收

- [x] 3.1 `scripts/test-worker-workbench.mjs`：fakeHost 不再忽略 handle；覆盖 ref 错用与 restart 失败分支。
- [x] 3.2 真机/沙箱：声明 workbench auto + keepDays>0 时，同岗位第二轮不目录冲突/不串改动；restart 失败时本轮 interrupted。附证据。
