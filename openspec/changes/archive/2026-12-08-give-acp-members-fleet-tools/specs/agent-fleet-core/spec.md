# Spec Delta — agent-fleet-core

## ADDED Requirements

### Requirement: 舰队工具面对 harness 中立

成员回合的工具面 SHALL 不因 harness 而减损。`fleet` / `fleet-architect` 两行作为内置能力 SHALL 在所有受支持的 harness 路径（dsh 单人、dsh pod、ACP）上以同一组服务名挂载，使成员获得 `report_status`、`escalate`、`dispatch_post`、`decision_queue` 等舰队动作。harness 的选择 SHALL NOT 影响成员的可执行动作面。

#### Scenario: ACP 岗位可报数

- **WHEN** 一个 ACP harness 的成员执行完回合
- **THEN** 其工具面含 `report_status`，可向同舰队提交报数
- **AND** 舰队驾驶舱的 KPI/日报可读到该成员的报数

#### Scenario: 同一舰队内两套 harness 的成员工具面对等

- **WHEN** 一支舰队内成员 A 用 dsh harness、成员 B 用 ACP harness
- **THEN** 两者的 MCP 行均含 `fleet` 与 `fleet-architect`
- **AND** `tools/list` 的结果中两者均能调用 `report_status`