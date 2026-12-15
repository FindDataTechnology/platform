# tide-dispatch-resilience — spec delta

## ADDED Requirements

### Requirement: Every dispatch failure has a named ladder, and the end of the ladder is a human

派发失败 SHALL 按族归类（env_death / capability / model_loop / bad_card / stale_worktree /
budget_refusal），每族一条有序处置阶梯；一次迈步 MUST 落 `task.dispatch_step` 事件
`{family, from, step, to}`。阶梯走完（含「全部候选 harness 都失败」）MUST 把卡落
`blocked` 且 `waiting_reason=dispatch_exhausted`——具名、可见、不再自动重派；
`tide inspect` SHALL 输出「派发耗尽 N」行。无失败事件时派发 MUST 与现状字节等价；
`TIDE_DISPATCH_LADDER=0` 完全回滚。

#### Scenario: a card whose harnesses all die lands on a named block

- **GIVEN** 一张卡在 doubao 上环境秒死 ×3、换 claude 又秒死 ×3、codex 不可用
- **WHEN** 阶梯走完
- **THEN** 卡是 blocked 且 waiting_reason=dispatch_exhausted
- **AND** 台账有逐步的 task.dispatch_step 事件（from/to 具名）
- **AND** inspect 出现「派发耗尽 1」

#### Scenario: no failure events means byte-identical dispatch

- **GIVEN** 台账无任何失败事件
- **WHEN** 派发
- **THEN** 输出与阶梯引入前逐字节一致（fixture 对拍）

### Requirement: A lane must not run pinned old code

派发前 SHALL 检查 lane worktree 与 gitee/main 的距离；落后超过阈值且无活 lane 的
worktree MUST 先修复（脏文件 preserve 到 wip 分支 → reset --hard）再派发；修复失败
MUST 走 stale_worktree 阶梯（不派发 + 具名步骤）。

#### Scenario: 902-commits-behind worktree is fixed or skipped, never dispatched as-is

- **GIVEN** 一个落后 60+ commits 且脏的 lane worktree、无活 lane
- **WHEN** 派发前预检
- **THEN** 脏文件在 wip/<taskId> 分支可找回，worktree HEAD = origin/main 后派发
- **AND** 若修复失败，该卡不派发且台账有 dispatch_step(stale_worktree)

### Requirement: Dispatch health is readable in one screen

`GET /api/tide/dispatch-health` SHALL 返回近 24h 失败族计数、每 harness 的
env_death/timeout/opening 率、阶梯各步次数与耗尽卡清单；匿名 401；与台账真值一致。

#### Scenario: the face mirrors the ledger

- **GIVEN** 台账近 24h 有 3 次 env_death（doubao 2、claude 1）
- **WHEN** GET /api/tide/dispatch-health
- **THEN** families.env_death = 3、harness.doubao 的计数 = 2
- **AND** exhausted 清单与 blocked/waiting_reason=dispatch_exhausted 的行一致
