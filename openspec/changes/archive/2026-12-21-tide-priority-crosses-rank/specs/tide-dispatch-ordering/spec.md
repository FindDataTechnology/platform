# tide-dispatch-ordering

## ADDED Requirements

### Requirement: 显式 operator 优先级可跨 MODE_RANK 层

`rankDispatchable`（scripts/tide-drive.mjs）SHALL 支持跨层排序：priority ≥ 阈值（默认 100，env `TIDE_OPERATOR_PRIORITY_FLOOR`）的调度单元排在所有低于阈值单元之前，不论 MODE_RANK 模式层。低于阈值的排序 SHALL 与现行规则逐值一致。

#### Scenario: 高优 pool 卡越过 rework

- **WHEN** 一个 pool 模式的 change 其 `MAX(priority)` = 200，同时存在 rework 模式 change（priority=0）
- **THEN** `--dry-run` 的 launch 列表中 pool 卡排在 rework 卡之前，且该行带 `[cross-rank]` 标记

#### Scenario: 低于阈值不跨层（回归）

- **WHEN** pool 卡 priority=50（< 默认 100），rework 卡 priority=0
- **THEN** rework 卡仍排在前（MODE_RANK 优先），与现行行为逐值一致

#### Scenario: 同层内 priority 排序不变

- **WHEN** 两个 pool 卡 priority 分别为 200 与 0
- **THEN** priority=200 排在前（现行同层规则保留）

### Requirement: tide prioritize 输出跨层语义

`tide prioritize` SHALL 在输出中如实告知该 level 是否跨层生效：level ≥ 阈值时明示「跨层生效」，低于阈值时明示「同层提前」。

#### Scenario: 200 报跨层

- **WHEN** `tide prioritize --change X --level 200`
- **THEN** stdout 含「跨层生效」字样，exit 0

#### Scenario: 50 报同层

- **WHEN** `tide prioritize --change X --level 50`
- **THEN** stdout 含「同层提前」字样，且不含「跨层」
