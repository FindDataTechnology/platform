# Spec Delta

## ADDED Requirements

### Requirement: 无 flake 历史的红点必须独立复跑证伪

当 e2e 预算判定某 spec 文件为红且该文件没有 flake 历史时，系统 SHALL 先在独立运行中对该文件复跑固定次数，再决定其性质，不得直接以一次红色定性为回归或直接放行。

#### Scenario: 复跑确认 flake

- **WHEN** 一个无 flake 历史的 spec 在独立运行中复跑 3 次全部通过
- **THEN** 该文件判为 flake 并登记进 flake 台账，后续 run 按台账判据对待

#### Scenario: 复跑确认回归

- **WHEN** 一个无 flake 历史的 spec 复跑中至少一次失败
- **THEN** 该文件按回归处理（红），不得登记为 flake

#### Scenario: 台账登记以文件名为键

- **WHEN** 一个 spec 文件被登记为 flake
- **THEN** 台账以该 spec 文件名为键记录，后续预算判定按此键识别其历史
