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

## 验证方复审补充（驳回项）

- [x] 4.1 E28 门内重复同一谓词的 `cwdMismatch`（与切换后检查之间无 await，恒 false）删除；cwd 校验由 `restart({cwd})` 之后那次真实检查承担。
- [x] 4.2 host `acquire` 的 `ref` 不再回退裸 `task.id`：无 claimRef 时用「task.id + 唯一后缀」，非法 ref 仍在建目录前抛出、不留 live 标记。验证：同 task 两次 acquire 得不同 ref；红绿已验。
