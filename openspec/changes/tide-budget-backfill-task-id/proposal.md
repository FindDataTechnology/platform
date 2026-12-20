---
stories: [us-tide-budget-backfill-task-id]
---

## Stories

- us-tide-budget-backfill-task-id

# Proposal: tide-budget-backfill-task-id — 复用段 worker 的回填账面以卡的真实 task_id 记账，不再落 task:undefined 泄漏行

## Why（2026-12-19 12:37–12:50 巡检 #6 实测）

- `tide budget status` 显示 `free=0 perHourRemaining=376 childrenRemaining=12`，`tide inspect --json` 显示
  `runningCards=4` 而 `openSessions=24`；`/tmp/tide-drive.log` 每拍 `0 launch(es) … free=0`，19 个待派
  change 全部 `no free slot this round (ranked beyond top 0; prioritise or wait)`（近 600 行 129 次）——
  并发被顶到 `maxLive=24` 上限，真在跑的 lane 只有 4 条。
- 泄漏源：`session_budget` 里有 20 条 `closed_at IS NULL` 的开行，`session_id` 形如
  `task:undefined:<毫秒时间戳>`、`task_id IS NULL`（2026-12-19 09:30:08 起：09:30–09:33 10 条、
  09:42 1 条、10:48–10:55 4 条、11:43–11:44 2 条、12:01–12:03 2 条、12:15 1 条；证据
  `sqlite3 -readonly ~/.facet/tide.db "SELECT session_id, task_id, opened_at FROM session_budget WHERE closed_at IS NULL"`）。
- 根因：`lib/wave-ledger.js` 的 `ensureBudgetRowOn(conn, task, now, agentName)`（提交 `3c7fc96c7` 引入）
  只读 `task.task_id`；而 `scripts/tide-run-backlog.mjs:5630` 的 `lease.action === "card"` 回填分支传进来的是
  camelCase 卡对象（只有 `task.taskId`，没有 `task.task_id`）→ `sessionId` 里 `${task.task_id}` 成了
  `undefined`，`INSERT OR IGNORE INTO session_budget (…, task_id, …)` 落一行 `task_id=NULL` 的开行成功；
  紧接着 `taskEvent(conn, task.task_id, "session.budget_backfill", …)` 撞
  `NOT NULL constraint failed: task_events.task_id` 抛错，被调用点 catch 成一条日志
  （`/tmp/pull-slots.log` 共 20 条 `回填账面失败 NOT NULL constraint failed: task_events.task_id`，如
  `bl-multi-harness-ladder--2.1`、`bl-crawl-capability-portable--1.2`、`bl-component-library-base-ui--5.1`）——
  每次复用段 worker 的回填都留下一行无人认领的孤儿开行。
- 为什么永远不被回收：`planStaleBudgetSessions`（`lib/wave-ledger.js`）对「无 task_id」的行明确
  `continue`（「conductor/host session: not ours to judge」），`node scripts/tide-session-reap.mjs --dry-run`
  实测 `open=23 stale=0 projected_live=23`；`tide inspect --apply` 的 budget-leak 面也只认有 task 的行。
  于是泄漏只增不减：20 条泄漏 + 4 条真 running = live 24/24 → `max-live-sessions` 拒派。
- 已查：无现存 change 覆盖此缺陷（`tide-budget-ledger-desync`、`tide-session-budget-reap` 已分别于
  12-18/12-17 归档，且都不涉及 `ensureBudgetRowOn` 的 camelCase 入参与 `task:undefined` 行）。

## What Changes

1. **`lib/wave-ledger.js` `ensureBudgetRowOn` 归一卡 id 并 fail-closed**：`const taskId = task?.task_id ?? task?.taskId`；
   `taskId` 缺失（null/undefined/空串）时 MUST 在写任何行之前抛错（不得先 INSERT 再在 taskEvent 上炸）；
   有 id 时 `session_id = \`task:${taskId}:${now}\``、`session_budget.task_id = taskId`、
   `session.budget_backfill` 事件的 `task_id` 也是它（camelCase 与 snake_case 入参结果一致）。
2. **`scripts/tide-run-backlog.mjs` 回填调用点**（`lease.action === "card"` 分支）：传入的卡对象补齐
   `task_id`（或改为 `ensureBudgetRowOn(getWaveDb(), { ...task, task_id: task.taskId }, …)`），与第 1 条双保险。
3. **存量孤儿行的具名回收**：`planStaleBudgetSessions`（`lib/wave-ledger.js`）新增一类可回收行——
   `task_id IS NULL` 且 `session_id` 以 `task:undefined:` 开头（正是本 bug 的写入签名，除此之外没有写入者），
   与现有 stale 行一样由 `tide-session-reap --apply` 写 `closed_at` + `close_reason='stale_reap'` 回收，
   `--dry-run` 只报告不落库；有 task_id 的 running 行仍永不回收。
4. **回归测试**：新增 `scripts/test-budget-backfill-task-id.mjs`（临时 SQLite 台账夹具，不写真实
   `~/.facet/tide.db`）：A1 camelCase 卡回填 → 行 task_id 正确、无 undefined、事件落库不抛错；A2 缺 id →
   抛错且 0 行落库；A3 孤儿 `task:undefined:` 开行被 plan/reap 回收（apply 后 closed_at 非空、
   close_reason='stale_reap'；有 task_id 的 running 行保持 open）。

## 判据（能红能绿）

- A1：`ensureBudgetRowOn(conn, { taskId: "bl-x--1.1", … }, now, "claude")` → `session_budget` 新行
  `task_id='bl-x--1.1'`、`session_id='task:bl-x--1.1:<now>'`，且 `task_events` 有该 task 的
  `session.budget_backfill` 事件；不抛 `NOT NULL constraint failed`。
- A2：`ensureBudgetRowOn(conn, { taskId: undefined }, now)` 抛错，`session_budget` 计数不变（不允许落
  `task:undefined:*` 行）。
- A3：夹具里预置一条 `session_id='task:undefined:123'`、`task_id=NULL`、`closed_at=NULL` 的行 → dry-run
  报告 1 条可回收；apply 后该行 `closed_at` 非空且 `close_reason='stale_reap'`；预置一条 running 卡的开行不被回收。
- 突变自证：把第 1 条还原成只读 `task.task_id` → A1 变红（测试须能抓回旧 bug）。

## Out of scope

- 不手工清理生产台账里现有的 20 行（须由本 change 的 reaper 落地后经 `tide-session-reap --apply` 回收）；
- 不改 `maxLive` / `maxNewPerHour` / `maxChildrenPerSession` 限额，也不改 `tide-session-reap` 的
  10min 窗口默认值；
- 不改「running 卡的会话永不回收」「无 task_id 的 conductor/host 会话不判」两条既有规则（只认
  `task:undefined:` 这一个签名）；
- 不修调度/池策略。