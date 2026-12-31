# acp-fleet-tool-parity Specification

## Purpose
TBD - created by archiving change scope-fleet-bridge-by-role. Update Purpose after archive.

## Requirements

### Requirement: ACP 成员获得与 dsh 相同的舰队工具行

为一个 ACP harness 的岗位启动运行时，runner SHALL 在 descriptor 派生的 MCP 行之后追加与 dsh 路径相同的舰队桥服务行（团队汇报、决策、派发等内置服务）。追加 MUST 使用与 dsh 路径相同的来源（同一个桥行构造函数或其按目标形状的变体），MUST NOT 为 ACP 另造一份地址或凭据。追加前 MUST 按该成员的生效工具面（pack 的 `resources.mcpTools` 与角色默认的并集）再裁一次：`fleet_apply` 与 `fleet_draft` MUST NOT 出现在任何非 conductor 成员的行里；conductor 的 `fleet-architect` 只保留只读三件；worker/reviewer/verifier 只保留 `fleet` 的 `report_status`/`escalate`；steward 保留 `report_status`/`escalate`/`decision_queue`/`decision_resolve`。被裁掉的行 MUST 沿用既有桥状态字段可观测，MUST NOT 表现为无解释的工具缺失。

#### Scenario: ACP 岗位能报数

- **WHEN** 一个 ACP harness 的岗位完成一回合
- **THEN** 它的工具面里有团队汇报工具，可调用并落库

#### Scenario: 行形状按目标表达

- **WHEN** 同一组桥行下发到 dsh 与 ACP 两种宿主
- **THEN** 两者来自同一来源，仅"行形状"（本地 loader 行 vs http 行）不同

#### Scenario: 执行岗拿不到舰队编制权

- **WHEN** 一个 worker/reviewer/verifier 的 ACP 岗位启动
- **THEN** 它的工具面不含 `fleet_apply`/`fleet_draft`，调用返回被拒；`fleet-architect` 为空

#### Scenario: conductor 只读舰队

- **WHEN** conductor 岗位启动
- **THEN** 它的 `fleet-architect` 只有 `fleet_list`/`fleet_spec_read`/`fleet_turns_read`，没有 `fleet_apply`/`fleet_draft`

#### Scenario: 桥行按声明收窄

- **WHEN** 一个岗位的 `resources.mcpTools` 只声明 `report_status` 与 `escalate`
- **THEN** 桥行里只出现这两个工具，其他 `fleet` 工具不出现

#### Scenario: 裁掉的行可观测

- **WHEN** 某岗位的 `fleet-architect` 行被工具面裁掉
- **THEN** 桥状态与原因可读，而不是工具面神秘地少了一组
