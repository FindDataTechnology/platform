# tide-pull-plan-priority-fidelity delta

## ADDED Requirements

### Requirement: sliceRound 切下的 capacityDeferred 条目 MUST 保留 mode 与 priority

`scripts/tide-drive.mjs` 的 `sliceRound` 在把未赶上本拍名额的条目放进 `capacityDeferred` 时，SHALL 保留原
ranked 条目的 `mode` 与 `priority`（缺省 priority 0）；drive 发布 pull-plan 时 MUST 把这两个字段原样带入
条目，使 `mergePlan` 的 `priority desc` 排序对 deferred 条目同样生效（`tide prioritize` 在领取制计划面可见）。

#### Scenario: A1 切下条目字段保真

- **WHEN** `sliceRound({ ranked: [{changeId:"prio",mode:"pool",priority:100},{changeId:"low",mode:"pool",priority:0},{changeId:"rw",mode:"rework",priority:0}], limit: 20, free: 0 })` 被调用
- **THEN** `capacityDeferred` 里 `prio` 条目 `priority === 100`、`mode === "pool"`；`rw` 条目 `mode === "rework"`；`low` 条目 `priority === 0`

#### Scenario: A2 计划面排序前置提权项

- **WHEN** 把 A1 的 `capacityDeferred` 按 drive 发布同款映射 `{ changeId, mode: p.mode ?? "pool", priority: p.priority ?? 0, at, repo }` 拼成 next，交给 `mergePlan([], next, { now })`
- **THEN** 结果顺序里 `prio`（priority 100）排在 `low`（priority 0）之前；两者同为 pool 模式

#### Scenario: A3 同优先级仍按 seq、planned 切片不变（回归）

- **WHEN** 两条同 mode 同 priority 的条目进入 `mergePlan`，或 `sliceRound` 在 `free > 0` 时切出 `planned`
- **THEN** 同优先级条目按 seq（到达顺序）排；`planned` 的成员与顺序与修复前一致