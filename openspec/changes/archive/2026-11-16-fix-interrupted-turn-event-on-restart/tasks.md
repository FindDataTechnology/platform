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

## 6. 上产与实测读数（2026-11-15 晚，已出片并滚到生产）

- [x] 6.1 首片 `sha-3b98f9a`（源 `9fe795404`）上产。**首轮实测 cell_restart 0 行**：216 条
  interrupted 记录全部 `interruptedAt: null` —— 载入改写只对「载入时还在 running」的记录盖戳，
  历史遗留的（早已持久化为 interrupted）走不到那条分支，而 sweep 只认带戳记录。
  ⇒ 补 6.2/6.3，第二片 `sha-ff3efda`（源 `ea6ac778c`）。
- [x] 6.2 历史记录补记：无戳的 interrupted 视为 legacy，补盖检测戳、`startedAt=lastRun`、
  `endedAt=startedAt`（零时长，`ended_at` NOT NULL 且结束时刻不可考；库内 `worker-slots`
  路径写的 interrupted 行即此惯例）。验证=单测新臂 + 上产实测按天分布回到真实日期。
- [x] 6.3 与槽位认领路径对账（spec：不重复记账）：`hasInterruptedTurnNear(memberId, startedAt, ±90s)`，
  命中则跳过不双记、照常打标、`skippedExisting` 独立计数。生产实测重叠 18/216。
- [x] 6.4 上产实证（pod 内读库，不看日志）：
  - cell `1da519d4c1c0bf89`：`cell_restart` 0 → **89 行**；cell `3fdc7b8e8ac03b68`：0 → **104 行**
    （日志 `recorded 104 interrupted execution turn event(s) at boot (103 legacy backfilled)`）。
  - 形状：历史行 `dur=0ms`，按天分布 `11-15:4 / 11-14:6 / 11-13:5 / 11-12:3 / 11-11:2 / 11-10:5 / …`
    ⇒ **落回真实丢失的那天**，没有堆到今天；本次重启打断的新行（3fdc 最新一条）`dur=259s`。
  - 标记：两 cell 的 `interrupted` 记录 **96/96、104/104** 全部带戳且已打标（幂等前提成立）。
  - 典型样本：投研首席 `m_1792725854512_ceyu5q` 的 11-15 那次补跑现在有一行
    `interrupted/cell_restart`（`started_at=00:52:23Z`），日聚合 `2026-11-15: turns=1 ok=0 failed=1`
    （此前那一格是空白）。
  - 未覆盖：cell `6db2b1b4b490223b`（16 条）本轮 0 行 —— 它**没起进程**（data 目录 mtime 停在
    02:19、无 cron-store 活动），属 cell 懒启动；下次 boot 会自己补，不是缺陷。
- [x] 6.5 回归与自证（第二片）：新用例 **9/9**；有效突变「legacy 直接跳过」⇒ 1 红、恢复即绿；
  `test-cron-*` + `test-fleet-*` + `test-user-questions*` 合计 **744/744** 绿；`--strict` valid。
- [x] 6.6 **归档（2026-11-16 00:5xZ）**：前置条件已由 content 满足——`origin/main` 的树里
  本修四处俱在（`cron.js` 的 `sweepInterruptedTurnEvents` / `drainPendingMakeups` /
  `PLATFORM_CRON_MAKEUP_SUPERSEDE_MIN` / `decideMakeupBeat`，`server/routes/fleets-db.js`
  的 `hasInterruptedTurnNear`），且产线镜像 `sha-af1fcb3` 正在跑（boot 日志
  `recorded N interrupted execution turn event(s) at boot`）。注：`b2941bbbc` 本身不在
  main 的谱系（合流取的是等价内容的不同提交），故本条判据按**树**判、不按提交谱系判。
