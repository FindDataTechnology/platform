# tide-segment-budget-session-key delta

## ADDED Requirements

### Requirement: 段常驻 worker 的预算会话按 lease.sessionKey 记账

`scripts/tide-run-backlog.mjs` 在 `lease.action === "start"` 时 SHALL 以 `lease.sessionKey`
（`${budgetParentId}:segment:${segment}:${seq}:${at}`）作为 `admitSession` 的 `sessionId` 并加入
`openBudgetSessions`；MUST NOT 再用 `${budgetParentId}:task:${task.taskId}:${Date.now()}` 作为
段常驻 worker 的预算会话 id。被预算拒绝时 MUST 仍 `segmentWorkers.abandon(lease)` 不占 live。
`lease.action === "card"` 复用分支与 `TIDE_SEGMENT_RESIDENT=0` 的 per_card 回落分支行为不变。

#### Scenario: A1 start 路径的预算行 session_id 等于 lease.sessionKey

- **WHEN** 段常驻池 `lease(task)` 返回 `action: "start"` 且调用方 admit 成功
- **THEN** `session_budget` 该行的 `session_id` 等于 `lease.sessionKey`（含 `:segment:`），
  不是 `backlog-run:...:task:<taskId>:...` 形

#### Scenario: A2 worker 退出（idle_exit / drain）后该行被关闭且不是 stale_reap

- **WHEN** worker 退出触发 `closeSession({ sessionId: act.sessionKey })`
- **THEN** 该行 `closed_at` 非空且 `close_reason` 不是 `stale_reap`

### Requirement: 复用与回落不回归

同一段连续 2 张卡（start → card 复用）SHALL 只开 1 行预算会话，卡结算后行仍归 worker 持有
（open），worker 退出时才关闭；`TIDE_SEGMENT_RESIDENT=0` 的 per_card 回落 SHALL 仍以 `:task:` 行
admit 并在卡结束 `closeSession` 关行。

#### Scenario: A3 同段 2 卡只 1 行、结算后仍 open

- **WHEN** 同一段第 1 张卡 start、第 2 张卡复用（card），第 1 张卡 settle
- **THEN** `session_budget` 中该段只有 1 行，settle 后仍 `closed_at IS NULL`，worker 退出后才非空

#### Scenario: A4 per_card 回落路径不变

- **WHEN** `TIDE_SEGMENT_RESIDENT=0`
- **THEN** 仍以 `backlog-run:...:task:<taskId>:...` 行 admit，卡结束 `closeSession` 后 `closed_at` 非空