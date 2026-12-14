# Proposal

## Why

运行工作台的 worker 车道两处破坏「一份运行一份工作台」与隔离诚实性：

1. **用 task.id 而非 claimRef。** `server/worker-slots.js:383-388` 的 `ctx.runWorkbench.acquire(task, { fleetId, memberId })` 不传同作用域的 `ledgerTurn`；`server/run-workbench-host.js:50-62` `const ref = handle?.claimRef || task?.id` 回退成 `task.id`。后果：同一 task 下一轮在 `WORKBENCH_KEEP_DAYS>0`（为检视调高时）复用同名目录——worktree 后端 `git worktree add` 报「目录已存在」→ 该轮以「工作台未建立」失败；directory 后端 `mkdir -p` 静默复用旧目录，把上轮文件算进本轮「改动」。对照主链 `cron-runner.js:2689` 正确传 `ledgerTurn`。
2. **cwd 切换失败被吞。** `worker-slots.js` 的 `worker.bridge.restart?.({ cwd: workbench.cwd })` 失败（最典型 dsh `restart already in progress`）只 `console.warn`，继续用**部署共享 cwd** 跑；E28 门只判 `isReady/isRestarting`、不校验当前 cwd 是否真切到工作台。于是回合在共享目录产生副作用，`changes()` 去测空工作台 → 记「无改动」，并与其他运行互相覆盖。对照主链 `cron-runner.js:2696-2704` 切不过去即 release 并判失败。

触发：workbench 是 opt-in（`workbench:"auto"`），一旦用户模板声明且保留期>0，同一岗位第二轮即可复现。

## What Changes

- worker 车道把同作用域的 `ledgerTurn`（含 claimRef）传给 `acquire`。
- host 侧 `ref` 不再回退裸 `task.id`：有 claimRef 用它，没有则用「task.id + 唯一后缀」的新 ref，避免同一 task 下一轮复用同名目录（`no-claim-store` / 非舰队调用这条边同样覆盖）；非法 ref 仍在建目录前抛出、不留 live 标记。
- `restart({cwd})` 后复核 `bridge.getCwd() === workbench.cwd`（在 await 之后，真实可判）；不等则 settle interrupted（复用 2.3 失败收口），绝不带旧 cwd 继续。E28 门里重复同一谓词的 cwd 子检查（两处之间无 await，恒 false 死码）删除，cwd 校验由切换后的这一次承担。
- 补测试：fakeHost 不忽略 handle，覆盖 ref 错用与 restart 失败分支。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `run-workbench` 的独占/隔离要求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/worker-slots.js`、`server/run-workbench-host.js`、`scripts/test-worker-workbench.mjs`。
- 影响人群：声明 `workbench:"auto"` 的舰队岗位（隔离与改动归属诚实性）。

**Non-goals**：不改主链（已正确）；不改工作台保留策略默认值。
