## ADDED Requirements

### Requirement: 孤儿 home 先量化、可回收必须过保留期

runner 材料化的每个 agent home（`<homeRoot>/<childKey>`，ACP 为 `<homeRoot>/ws/<agentKey>`）在 agent 离开服务集后 SHALL 被周期性地列量（孤儿 home 事实：key/字节/年龄）并经事件通道记录，使不可见占用可查。回收 SHALL 默认关闭（`orphanHomeRetainDays = 0` 仅测量）；开启时 SHALL 仅回收满足以下全部条件的 home：超过保留期、其 key 既不在重新列举的服务集也不在保留白名单、且删除前二次确认服务集未变。回收 MUST 记日志与审计事件，MUST NOT 静默删除。保留期内的 home 与服务集内（含 warm zone）的 home MUST NOT 被回收。

#### Scenario: 只测量不删除（默认）

- **WHEN** `orphanHomeRetainDays` 为 0 且存在已离开服务集的 home
- **THEN** 该 home 的字节与年龄经 `orphan_home` 事件可查，磁盘内容不变

#### Scenario: 超龄孤儿被回收并留审计

- **WHEN** `orphanHomeRetainDays > 0`，一个 home 的年龄超过保留期且其 agent 不在服务集
- **THEN** 该目录被删除，并产生 `orphan_home_reclaimed` 审计事件（含 key/字节/时刻）

#### Scenario: 服务集内的 home 不被回收

- **WHEN** 回收时该 agent 重新回到服务集（含 warm zone）
- **THEN** 对应 home 保留，不产生回收事件