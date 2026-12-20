# tide-budget-backfill-task-id delta

## ADDED Requirements

### Requirement: session_budget 回填以卡的真实 task_id 记账

`ensureBudgetRowOn` 回填 `session_budget` 开行时 SHALL 同时接受 snake_case 与 camelCase 的卡对象并把真实
卡 id 写进 `session_budget.task_id`、`session_id` 与 `session.budget_backfill` 事件；拿不到 id 时 MUST
在写入任何行之前抛错；`planStaleBudgetSessions` / `tide-session-reap` SHALL 回收 `task_id IS NULL` 且
`session_id` 以 `task:undefined:` 开头的泄漏开行。

#### Scenario: 复用段 worker 回填账面（camelCase 卡对象）→ 记到真实 task_id

- **WHEN** `ensureBudgetRowOn(conn, { taskId: "bl-x--1.1", … }, now, "claude")` 被调用
- **THEN** `session_budget` 新行 `task_id='bl-x--1.1'`、`session_id='task:bl-x--1.1:<now>'`（不含
  `undefined`），且 `task_events` 落一条 `session.budget_backfill`（`task_id='bl-x--1.1'`），
  不再抛 `NOT NULL constraint failed: task_events.task_id`；snake_case 入参结果一致

#### Scenario: 拿不到卡 id → 拒绝落行

- **WHEN** `ensureBudgetRowOn(conn, { taskId: undefined }, now)` 被调用
- **THEN** 抛错，且 `session_budget` 表行数不变（不存在新的 `task:undefined:*` 行）

#### Scenario: 存量 `task:undefined:` 孤儿开行被具名回收

- **WHEN** 台账里存在 `session_id='task:undefined:<ts>'`、`task_id IS NULL`、`closed_at IS NULL` 的行，
  执行 `tide-session-reap --apply`
- **THEN** 该行被写 `closed_at` 与 `close_reason='stale_reap'`；`--dry-run` 只报告不落库；
  有 task_id 的 running 卡会话保持 open，其余无 task_id 的 conductor/host 会话仍不判
