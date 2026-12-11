# kernel-host-consumption Specification

## Purpose
TBD - created by archiving change converge-kernel-consumption-and-attribution. Update Purpose after archive.

## Requirements

### Requirement: 消费闸在 CI 对真树执行

逐路由消费形态检查（`check-kernel-consumption.mjs`）SHALL 在发布 CI 对真实仓库树执行，与内核版本漂移检查同一阶段；fixture 单测 SHALL NOT 被当作该判据的替代——fixture 绿而真树红 SHALL 阻断发布门。

#### Scenario: 真树 own-implementation 阻断 CI

- **WHEN** `source-of-truth.json` 中任一业务路由为 `own-implementation`，或声明与真实 import 不符
- **THEN** CI 的该项以非零退出，发布门不通过

#### Scenario: 仅 fixture 测试不算数

- **WHEN** `test/check-kernel-consumption.test.mjs` 全绿但 CI 未运行真树检查
- **THEN** 该判据视为未触达，审查 SHALL 判为缺口
