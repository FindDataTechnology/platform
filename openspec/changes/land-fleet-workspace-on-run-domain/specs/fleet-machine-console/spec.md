## ADDED Requirements

### Requirement: 驾驶舱展示舰队声明的共享盘

机器驾驶舱的舰队详情（`/fleets/:id`）SHALL 展示该舰队声明的共享盘（盘地址 + 声明来源）；仅在舰队实际声明时展示，未声明时 SHALL 与引入前一致，MUST NOT 出现空态共享盘条目。

#### Scenario: 声明的舰队显示盘

- **WHEN** 打开声明了 workspace 的舰队驾驶舱
- **THEN** 详情展示盘地址，来源标注为舰队声明

#### Scenario: 未声明不展示

- **WHEN** 舰队未声明 workspace
- **THEN** 驾驶舱不显示任何共享盘条目