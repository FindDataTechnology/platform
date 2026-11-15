## Why

任务引擎的 arm 路径会**静默吞掉解不开的调度**。机制逐层实测（2026-11-15）：

1. `cronParser.parseExpression("0 9 * * *", { tz: "Shanghai" })` **不抛** —— parse 阶段不校 tz；
   只有 `.next()` 才报错（`CronDate: unhandled timestamp: null`）。
2. `node-schedule.scheduleJob({ rule, tz }, cb)` 对坏 tz **同样不抛** —— 返回 `false`、
   `nextInvocation()` 为 `null`。
3. `cron.js scheduleJob` 只在**抛错**时才把任务标成 `status:"error"`；返回 false 不触发任何
   分支，任务停在 `"scheduled"`、arm「成功」却永不触发。

线上实况就是结果：`job_1793545719158_u4ar00`（tz=`"Shanghai"`，IANA 名是 `Asia/Shanghai`），
末次执行 2026-11-07，此后 7 天一条不跑，`status` 仍 `"scheduled"`、`paused:false`。

写路径的时区闸（`validateTimezone`，Intl 判据）只拦**新写入**；已经写坏的存量值每次重启
走到 arm 时被静默吞掉——没有任何记录行、没有状态变化、读面与「正常排期中」逐字同形。
修法是让「arm 出不来下一次触发」抛给既有的 catch，落成 `status:"error"` 并点名坏值
（`status`/`error` 都在 `saveTasks` 的落盘白名单里），使存量坏调度在**下一次重启时自曝**。
坏句柄 `false` 在 catch 里清成 `null`，避免 `refreshNextRun` 的 `task.job?.nextInvocation()`
对 falsy 句柄误调用。

## What Changes

- `cron.js scheduleJob`：arm 之后若 `nextInvocation()` 不存在，抛出点名 `tz` 的错误
  （交给既有 catch → `status:"error"` 落盘）；catch 中把 `task.job` 清成 `null`。
- 新增车道守卫 `scripts/test-cron-arm-silent-stall.mjs`（4 条）：
  存量坏 tz 任务重启后必须可见地坏掉（含落盘）、有效 tz 正常 arm、暂停的坏 tz 任务不报错
  ——不跑是所有者的本意。

## Impact

- 受影响 specs：`cron-module`（+1 requirement）
- 行为变化：以前静默停摆的存量任务在**下一次重启后**变为 `status:"error"`、`error` 点名
  tz —— 这是把已发生的故障从不可见变成可见，不改变任何成功/失败口径。
