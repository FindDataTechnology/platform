## ADDED Requirements

### Requirement: 舰队级共享盘声明必须被运行域存储并被运行时消费

共享工作区的舰队级声明（本能力 4.1，供给域已落）SHALL 在运行域具备同形存储（`fleets.workspace`，`{root, members}`）与读面透传；该声明 MUST NOT 只停留在供给域的库里而无任何宿主消费它。

运行域在组合某舰队成员的部署描述符时 SHALL 把舰队声明合成 `descriptor.workspace.shared = {root, tenant, unit}`，使组合的 sharedWorkspace 分支真正被驱动；MUST NOT 要求部署者再逐 agent 声明一遍。agent 级 `serving.workspace.shared` 与舰队级同时声明且不一致时，agent 级（更具体）SHALL 胜，组合记录 SHALL 标注 `workspaceSource`，MUST NOT 静默二选一。

#### Scenario: 舰队声明驱动运行时落盘

- **WHEN** 一支舰队声明 workspace root，其成员经 from-template 铸队（无 agent 级声明）
- **THEN** 组合的 `descriptor.workspace.shared.root` 等于声明盘根，材料化 dataDir 落在该盘

#### Scenario: agent 级覆盖胜且留痕

- **WHEN** agent 级与舰队级声明同时存在且不一致
- **THEN** `descriptor.workspace.shared` 取 agent 级值，且 `workspaceSource` 为 "agent"