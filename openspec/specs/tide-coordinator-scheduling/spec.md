# tide-coordinator-scheduling Specification

## Purpose
TBD - created by archiving change tide-coordinator-scheduling. Update Purpose after archive.

## Requirements

### Requirement: Coordination scheduling runs in shadow mode before authority

 协调岗排期 MUST 先以影子模式运行：每拍产出计划并与机械排期做一致率统计、分歧
项可回放；接管 MUST 以「影子期数据达标 + 人确认」为门；任何时刻开关可回滚到
机械排期（字节等价）。计划 MUST NOT 含新 change 立案（proposer 边界）。

#### Scenario: shadow compares against mechanical order

- **GIVEN** 影子模式开启
- **WHEN** 每拍 drive
- **THEN** 计划与机械 top-slice 的一致率与分歧清单写入可回放事件
- **AND** 负例：计划为空时一致率 0 且分歧=全部机械项（不静默通过）

#### Scenario: authority requires evidence and can roll back

- **GIVEN** 影子期数据达标且人确认
- **WHEN** 协调岗接管 launch 顺序
- **THEN** 开关回滚即恢复机械排期（字节等价）
