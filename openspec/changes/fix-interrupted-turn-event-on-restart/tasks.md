# Tasks

## 1. 载入时留痕（task-engine）

- [x] 1.1 `loadTasks()` 里 `running → interrupted` 改写时写 `t.interruptedAt = Date.now()`（与既有 `t.error = "cell restarted during execution"` 同一处）。验证=单测：写一条 `state:"running"` 记录进存储、`loadTasks()` 后该记录 `state==="interrupted"` **且** `interruptedAt` 为有限数字，且再次 `loadTasks()` 不改变它（不是每次载入都刷新）。
- [x] 1.2 导出打标入口 `markInterruptionRecorded(id, at)`：设置 `interruptionRecordedAt` 并返回是否命中。验证=单测：命中返回 true 且字段落上；不存在的 id 返回 false。

## 2. 开机补一条回合事件（server）

- [x] 2.1 `server.js` 在 `cron.initCron(...)` 之后加 `sweepInterruptedExecutions()`：遍历 `engine.allRecords()`，对 `state==="interrupted" && Number.isFinite(t.interruptedAt) && !t.interruptionRecordedAt` 的记录调 `ctx.recordFleetTurnEvent(job, { ok:false, interrupted:true, error }, { startedAt, endedAt })`（`startedAt = Date.parse(t.lastRun)` 有效则用之、否则 `interruptedAt`；`endedAt = Date.now()`），随后 `engine.markInterruptionRecorded(...)`；结束时若有任何变更 `engine.saveTasks()`。整段 try/catch，失败只 warn。验证=单测注入假 db，断言恰好一行 `status=interrupted`、`errorKind=cell_restart`、`startedAt <= endedAt`。
- [x] 2.2 幂等：同一条记录第二次 sweep 不写第二行。验证=同一进程里连跑两次 sweep，断言写入行数 1 且第二次 0。
- [x] 2.3 无舰队归属的普通定时任务不产事件、不算失败：验证=构造只带 `preset`（无 `sourceTag`/`origin.fleet`）的记录，断言 `appendTurnEvent` 零调用且 sweep 正常结束。
- [x] 2.4 不误伤：`state` 为 `ok/failed/skipped/queued/paused` 的记录一条都不碰。验证=四种状态各放一条，断言零写入。
- [x] 2.5 写事件抛错不阻断启动：验证=让假 db 的 `appendTurnEvent` 抛错，断言 sweep 不抛、其余记录仍被处理（标不标 `interruptionRecordedAt` 以「事件真的落了」为准——抛错时不标，下次重启还能重试）。

## 3. 规格

- [x] 3.1 `openspec/changes/fix-interrupted-turn-event-on-restart/specs/agent-fleet-core/spec.md` 增一条 ADDED 要求（带 `#### Scenario:`），说明「重启打断的执行 SHALL 在载入后落一条 `status=interrupted`、`errorKind=cell_restart` 的回合事件；同一条记录 SHALL 只落一次」。验证=`openspec validate fix-interrupted-turn-event-on-restart --strict` EXIT=0。
- [x] 3.2 澄清边界写进场景：无舰队归属不产事件；事件写入失败 SHALL NOT 阻断启动，且 SHALL 在下一次重启重试。

## 4. 回归

- [x] 4.1 `node --test scripts/test-cron-interruption-turn-event.mjs` 全绿；人为让 sweep 不写事件时 2.1/2.2 必须变红（自证能红）。
- [x] 4.2 既有 cron/engine 用例不回归：`node --test scripts/test-cron-catchup.mjs scripts/test-cron-missed-watermark.mjs scripts/test-cron-round-rotation.mjs` 全绿。

## 5. 实测读数（2026-11-15，本分支）

- `node --test scripts/test-cron-interruption-turn-event.mjs` → **7/7 绿**。
- **红证（有效突变，不是语法错）**：把 sweep 改成空转（`if (true) continue`）后同一文件 **3 绿 / 4 红**，
  红的正是「恰一行」「无归属仍打标」「写失败重试」「对照臂」四条；恢复后回到 7/7。
  （第一次突变写成 `void 0; void {...}` 造成语法错、红在装载不在断言 —— 那不算自证，已作废。）
- 回归：`test-cron-catchup` / `test-cron-missed-watermark` / `test-cron-round-rotation` /
  `test-cron-decisions` **35/35 绿**；`test-cron-list-view` / `test-cron-parity` /
  `test-cron-session-rotation` **23/23 绿**；`test-fleet-turn-events` / `test-fleet-core` /
  `test-fleet-event-wake` / `test-fleet-report-lane` **103/103 绿**。
- `node --check` 四个改动文件全通过；`openspec validate --strict` EXIT=0。
