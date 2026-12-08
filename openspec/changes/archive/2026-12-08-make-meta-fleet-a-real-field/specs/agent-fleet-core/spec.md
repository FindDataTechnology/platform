## ADDED Requirements

### Requirement: 舰队记录携带内部元团队标记

Fleet 一等对象 SHALL 携带 `internal` 布尔字段（缺省 false，表示普通舰队；true 表示内部元团队）。该字段 SHALL 随舰队记录持久化，经 `getFleet`/`listFleets` 读回，且 SHALL NOT 影响岗位身份、组织树或节奏对账语义。

写该字段 SHALL 仅管理员可用：普通 owner 不得自封内部元团队以获取派发保留车道。

#### Scenario: 标记与取消标记

- **WHEN** 管理员把某舰队 `internal` 置 true 后再置 false
- **THEN** 读面先后回读 true / false，舰队其余字段与岗位不变

#### Scenario: 旧行默认普通

- **WHEN** 读取一条迁移前创建、没有 `internal` 值的舰队记录
- **THEN** `internal` 为 false

### Requirement: 元团队判定来源在读面可辨

舰队读面 SHALL 提供 `metaSource` 字段区分三种状态：`"record"`（记录标记）、`"config"`（仅部署配置命中，迁移期兜底）、`null`（普通舰队）。SHALL NOT 把所有非内部舰队一律标为 `"config"`。

#### Scenario: 三态可读

- **WHEN** 分别查看记录标记的舰队、仅配置命中的舰队、两者都不命中的舰队
- **THEN** `metaSource` 分别为 `"record"`、`"config"`、`null`
