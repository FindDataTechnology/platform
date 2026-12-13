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

### Requirement: 路由清单变化必须与内核导出一致

归属台账声明的路由集合 SHALL 与内核公开包实际导出的路由集合逐条一致；包新增或删除一条路由而台账未同步时 MUST 判红并点名差异，MUST NOT 让台账静默停留在旧路由数。

#### Scenario: 新增路由未登记

- **WHEN** 包已导出 `work` 路由，而台账仍只列四条
- **THEN** 体检判红并点名缺失的路由 `work`

#### Scenario: 台账多列已删路由

- **WHEN** 包已移除某路由，而台账仍列出它
- **THEN** 体检判红并点名该陈旧条目
