# ability-contract-runtime Specification

## Purpose
在常驻 ACP 会话与 spawn 任务挂载 Ability 时评估声明式契约（required MCP 与授权权限），不满足时在打开运行时前以 ABILITY_CONTRACT_VIOLATION 阻断并注入契约状态。

## Requirements

### Requirement: 必需 MCP 声明必须真实可接线

`evaluateAbilityContract` SHALL 将 manifest 中 `mcpServers[].required === true` 的声明与运行时 `mcpPlan` 的已解析行核对；任一 required 声明未解析时 `ok === false` 并产生 `mcp_unresolved` violation。spawn 运行时与 resident ACP 回合准备阶段 MUST 在契约不满足时阻断并返回 `ABILITY_CONTRACT_VIOLATION`，不得继续开会话或回合。

#### Scenario: required MCP 缺失阻断，存在时放行

- **WHEN** ability 声明 `{ registryName: "legal-search", required: true }`，对应会话/任务的 MCP plan 未解析该服务器
- **THEN** `evaluateAbilityContract` 返回 `ok=false` 与 `mcp_unresolved`，work-session 在打开 ACP 会话前抛 `ABILITY_CONTRACT_VIOLATION`，ACP chat 回合开始前失败；operator config 提供同名服务器时同一流程成功并记录 resolvedMcp

### Requirement: 可选 MCP 未接线透明呈现

未标记 `required` 的 MCP 声明未解析时 SHALL 不阻断，但必须在 `contract.unresolvedMcp` 与追加提示词中明确标记为未接线；权限只有在调用方提供 `grantedPermissions` 时才参与判定，未提供时 `permissionsEvaluated=false`。

#### Scenario: 可选 MCP 未接线不阻断但有状态记录

- **WHEN** ability 声明 `{ registryName: "optional-tool" }`（无 required）且该服务器未配置
- **THEN** `evaluateAbilityContract.ok === true`，`unresolvedMcp` 包含 optional-tool，提示词出现未接线说明
