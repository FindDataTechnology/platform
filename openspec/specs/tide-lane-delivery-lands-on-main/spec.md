# tide-lane-delivery-lands-on-main Specification

## Purpose
TBD - created by archiving change tide-lane-delivery-lands-on-main. Update Purpose after archive.

## Requirements

### Requirement: Lane deliveries land on main automatically, closing the ci-admit-merge loop

collector 落成交付提交后，pump MUST 把该提交前滚到 main（cherry-pick 或
fast-forward 检查后 merge，绝不 force；只含白名单文件），并写
`task.delivery_landed`（含 laneSha/mainSha 映射）。前滚冲突 MUST 记
`task.delivery_land_conflict`（点名冲突文件）且有界重试（同一交付 ≤2 次）。
`TIDE_LAND_ON_MAIN=0` 时行为与现状字节等价。

#### Scenario: delivery lands and gate.ci becomes satisfiable

- **GIVEN** 一张卡 settle 为 deliverable_observed，交付提交只在 lane 分支
- **WHEN** 下一拍 pump 运行
- **THEN** 交付前滚到 main，写 `task.delivery_landed`
- **AND** 下一刀绿快照后 gate.ci 可转 pass，无需人工 cherry-pick

#### Scenario: conflicting landing is named and bounded

- **GIVEN** main 已前进且与交付改动相交
- **WHEN** 前滚失败
- **THEN** 写 `task.delivery_land_conflict` 并点名冲突文件
- **AND** 同一交付最多尝试 2 次后停止（不无限重试）；交 rework 或人工

#### Scenario: disabled switch is byte-equivalent

- **GIVEN** `TIDE_LAND_ON_MAIN=0`
- **WHEN** 任何交付结算
- **THEN** 不执行 landing、不写 landing 事件，行为与现状字节等价
