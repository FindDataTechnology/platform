## ADDED Requirements

### Requirement: 舰队级共享盘声明在运行域同形可读

共享工作区的舰队级声明（`{root, members}`）SHALL 在运行域具备同形存储（`fleets.workspace`）与读面透传，MUST NOT 只停在供给域的库里而无宿主可消费。读回的 `workspace` SHALL 与声明同形——`root` 原样、`members` 不丢，MUST NOT 凭空补 `tenant`/`unit`（那是组合期派生，不是声明的一部分）。

#### Scenario: 声明落到运行域且读回同形

- **WHEN** 一支舰队声明 `workspace = {root, members}`
- **THEN** 运行域读回的 `workspace.root` 与声明一致、`members` 保留，且未被声明时读面不凭空补出 `tenant`/`unit`

#### Scenario: 从未声明的旧行读回 null

- **WHEN** 一支早于本要求创建的舰队被读回
- **THEN** 其 `workspace` 为 `null`，MUST NOT 发明一个空的 `{}` 让下游把它当成声明

### Requirement: 舰队声明必须被组合环消费为共享盘参数

运行域在组合某舰队成员的部署描述符时 SHALL 把舰队声明合成 `descriptor.workspace.shared = {root, tenant, unit}`，使组合的 sharedWorkspace 分支真正被驱动；MUST NOT 要求部署者再逐 agent 声明一遍。agent 级 `serving.workspace.shared` 与舰队级同时声明且不一致时，agent 级（更具体）SHALL 胜，组合记录 SHALL 标注 `workspaceSource`，MUST NOT 静默二选一。

#### Scenario: 舰队声明驱动运行时落盘

- **WHEN** 一支舰队声明 workspace root，其成员经 from-template 铸队（无 agent 级声明）
- **THEN** 组合的 `descriptor.workspace.shared.root` 等于声明盘根，材料化 dataDir 落在该盘

#### Scenario: agent 级覆盖胜且留痕

- **WHEN** agent 级与舰队级声明同时存在且不一致
- **THEN** `descriptor.workspace.shared` 取 agent 级值，且 `workspaceSource` 为 "agent"

#### Scenario: agent 单独声明照旧生效

- **WHEN** 舰队未声明 `workspace`，而某成员自带 agent 级 `serving.workspace.shared`
- **THEN** 该成员的共享盘照旧由 agent 级声明驱动，行为与本要求引入前一致

#### Scenario: 未声明不改变行为

- **WHEN** 舰队没有声明 workspace
- **THEN** 组合与运行时行为与引入本要求前一致，不产生空的 `workspace.shared`
