---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：段常驻 worker 的预算会话 id 与 worker 持有的 sessionKey 对不上（admit 用 :task:<taskId>:<ts>，idle_exit 按 :segment:<seg>:<seq>:<at> 去关），正常完成的会话行永远关不掉、10 分钟后被 reapStaleBudgetSessions 打成 stale_reap，虚占 session_budget live 槽（用户 goal：弄清为什么 stale_reap 这么高，修系统性缺陷）"
---

# Proposal: tide-segment-budget-session-key — 段常驻 worker 的预算会话按契约用 lease.sessionKey 记账，不再漏成 stale_reap

## Why（2026-12-20 02:15–02:30 用户追问「超时怎么会这么高」实测）

- 巡检口径里的「超时回收 36」是误读：`session_budget.close_reason='stale_reap'` 由
  `lib/wave-ledger.js::reapStaleBudgetSessions` 写，不是回合超时。近 24h `task_events` 里
  `turn_timeout` 类事件 0 条，`/tmp/drive-*.log` 里 `turn_timeout` 也是 0。
- 24h `session_budget`（opened 1229 行）close_reason 分布：
  `(null) backlog-run 669`、`stale_reap backlog-run 410`、`settle task 101`、`stale_reap task 25`、
  `(null) task 18`、其余 6。12h 内 `session_id ~ ':segment:'` 的行 **0 条**，backlog-run 行全是
  `backlog-run:<waveId>:<ts>:task:<taskId>:<ts>` 形（456 null + 344 stale_reap）。
- 被 reap 的行年龄几乎都是 600s 整（10.0 分钟）——缺省 `SESSION_REAP_DEFAULT_WINDOW_MS=10min`，
  判据是「task 非 running 且 age>window → why=aged_non_running」；`session.stale_reap` 事件里
  `taskStatus` 取到 `ready`（正常结算落点）或 `done`。例：
  - `bl-lex-private-distribution-full`：01:57:01 `segment_worker.start` + `task.transition→running`，
    02:09:05 `task.convergence`（converged, end_turn），02:09:12 `task.settled reason=ok → ready`，
    同一秒 `session.stale_reap`（ageMs 730876, why aged_non_running, taskStatus ready）。
    是一张正常完成的卡，不是超时。
  - `bl-crawl-capability-portable--1.1`：opened 01:42:19 → reaped 01:52:20（600s 整）。
- 根因（会话 id 两套规则）：
  1. `lib/segment-worker.js:177` 为段常驻 worker 生成
     `sessionKey = sessionIdFor({segment, seq, at}) = ${budgetParentId}:segment:${segment}:${seq}:${at}`，
     契约注释（同文件 L75）写明「`lease.action === "start"` 时调用方 admitSession(lease.sessionKey)」；
  2. 但 `scripts/tide-run-backlog.mjs:5665` 在 start 路径实际用
     `sessionId = task.__preAdmitted ?? `${budgetParentId}:task:${task.taskId}:${Date.now()}`` 去
     `admitSession(...)`（L5668），并以这个 `:task:` id 入 `openBudgetSessions`；
     随后 L5694 `lease.action === "start"` 只置 `persistent = true`，**没有**把 sessionId 换成
     `lease.sessionKey`；
  3. 卡结束 settle：`lib/wave-ledger.js:2580` 的 settle 关行 SQL 只匹配
     `session_id LIKE 'task:%'`（`task:<taskId>:<ts>` 回填行才匹配），`backlog-run:...:task:...`
     不匹配；`persistent=true` 的段常驻路径在 `finally`（`tide-run-backlog.mjs:6132`）也不调
     `closeSession`（注释：交给 idle_exit / drain / 信号清理）；
  4. idle_exit / drain：`releaseSegmentWorkerExits`（L5287）按 `closeSession({sessionId: act.sessionKey})`
     关的是 `:segment:...` 那个 id —— `session_budget` 里根本没有这一行（12h 0 条）→ no-op；
  5. 于是每个走段常驻 start 的会话行永远开在 live 里，直到 10 分钟后 reap 看到任务已非 running
     （settled→ready）才被关掉，并打上 `stale_reap / aged_non_running` 标签。
- 影响：
  1. `live = COUNT(*) WHERE closed_at IS NULL` 被这些「已完成未关」的行虚占：02:25 实测
     open 17 行 = running 12 + **ready 4** + 无任务 1（后 5 条是虚占）；`free` 因此被压低，
     12h 内 `session_budget_refusals` 有 11 次 `max-live-sessions` 拒派；
  2. 台账把正常完成误记为 stale_reap（24h 410 条），巡检/digest 会把「超时」看高；
  3. 每张卡的「结算→reap」之间最多额外占槽 10 分钟，`maxLive=18` 的并发被吃掉一截。
- 已查无现存 change 覆盖：`tide-budget-backfill-task-id` 只修 `ensureBudgetRowOn` 的
  camelCase task_id（`task:undefined` 孤儿行）；`tide-session-budget-reap` 12-17 已归档（reap 机制本身）。

## What Changes

1. **start 路径按契约用 lease.sessionKey 记账**：`scripts/tide-run-backlog.mjs` 的
   `lease.action === "start"` 分支——`admitSession` 的 `sessionId` MUST 取 `lease.sessionKey`
   （`${budgetParentId}:segment:${segment}:${seq}:${at}`），而非
   `${budgetParentId}:task:${task.taskId}:${Date.now()}`；`openBudgetSessions.add(sessionId)` 同值；
   被预算拒绝时仍 `segmentWorkers.abandon(lease)`（不占 live、不留 idle_exit）。
   `lease.action === "card"`（复用）分支与 `per_card` 回落分支行为不变。
2. **退出即关行**：`releaseSegmentWorkerExits` 继续 `closeSession({sessionId: act.sessionKey})`，
   现在它会命中真实存在的行（closed_at 非空）；settle 的 `LIKE 'task:%'` 关行 SQL 不变
   （段常驻会话是跨卡的，不能在单卡 settle 时关）。
3. **回归测试**：新增 `scripts/test-segment-budget-session-key.mjs`（`node --test`，临时 SQLite 台账
   夹具，不写真实 ~/.facet/tide.db / PG）：
   - A1：`SegmentWorkerPool` 起 worker（start）→ 调方按契约 admit `lease.sessionKey` 后，
     `session_budget` 行的 `session_id` 等于 `lease.sessionKey`（含 `:segment:`），且不是
     `backlog-run:...:task:<taskId>:...` 形；
   - A2：worker 退出（idle_exit / drain 路径调 `closeSession(act.sessionKey)`）后该行 `closed_at`
     非空、`close_reason` 不是 `stale_reap`；
   - A3：同一段连续 2 张卡（start → card 复用）只产生 1 行预算会话，卡结算后该行仍归 worker 持有
     （open），worker 退出时才关闭；
   - A4（回归）：`TIDE_SEGMENT_RESIDENT=0` 的 per_card 路径仍按 `:task:` 行 admit、卡结束
     `closeSession` 关行（`closed_at` 非空）；
   - 突变自证：把 start 路径的 sessionId 改回 `${budgetParentId}:task:${task.taskId}:...` →
     A1/A2 红（行关不掉）。

## 判据（能红能绿）

- 见上 A1–A4，全部写进 `scripts/test-segment-budget-session-key.mjs` 的 `node --test` 断言；
  A1/A2 是主线（start 会话按 lease.sessionKey 记账且 worker 退出能关掉，不再漏成 stale_reap）；
  A3/A4 证明复用与回落不回归。