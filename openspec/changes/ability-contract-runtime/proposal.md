# Change: ability-contract-runtime

## Why

Ability manifest 已声明 `contract`、`skills`、`mcpServers`、`permissions`，但运行时主要把这些信息渲染进提示词：MCP 声明没有校验是否真正可接线，`required` 的工具依赖缺失时也能静默开会话，权限只展示不判定。要支撑“客户无需知道 ability 代码即可无感使用”，契约必须在挂载/回合准备阶段被编译、评估并在必需项缺失时阻断。

## What Changes

1. 新增 `lib/ability-contract.js`（纯 ESM，无 IO）：
   - `abilityContractDeclarations(snapshot)`：从 mount snapshot 提取去重后的 `mcpServers`（保留 `registryName`、`allowTools`、`required`、来源 ability/version）与 `permissions`（字符串数组去重）。
   - `evaluateAbilityContract(snapshot, { mcpPlan = null, grantedPermissions = null } = {})`：返回 `{ ok, requiredMcp, optionalMcp, resolvedMcp, unresolvedMcp, permissions, grantedPermissions, missingPermissions, permissionsEvaluated, violations }`。`required: true` 的 MCP 未出现在 `mcpPlan.resolved`（或 `mcpPlan.rows`）的 `name/ref` 中即产生 violation（`mcp_unresolved`）；提供了 `grantedPermissions` 数组时，任何声明的 permission 不在其中即产生 `permission_missing` violation；未提供 `grantedPermissions` 时 `permissionsEvaluated: false` 且不据此判定失败（由能拿到授权的调用方传入）。
   - `abilityContractPromptSection(result)`：渲染简短状态行（已接线 MCP、必需缺失、权限评估状态），供提示词追加；不泄露密钥。
2. `lib/ability-context.js`：`abilityPromptContext(snapshot, opts)` 支持可选 `contract` 参数，将 `abilityContractPromptSection` 追加到 prompt 末尾并返回 `contract` 摘要（不改变已解析 snapshot 的 digest）。
3. `facet/cli/work-session.mjs`（spawn 运行时）：
   - 在解析出 ability snapshot 后，通过 `lib/ability-contract.js` 提取声明，并用现有 `buildWorkMcpPlan`（`packsDir: null`，从 operator config / market catalog 解析 `registryName`）生成 ability MCP plan；将有线行与现有 pack/capability `mcpPlan` 合并去重后交给会话。
   - 用 `grantedPermissions`（优先 `task.card.grantedPermissions`，其次 `env.FACET_ABILITY_GRANTED_PERMISSIONS` 的逗号分隔列表）评估契约；`evaluateAbilityContract.ok === false`（必需 MCP 未接线或已提供授权但缺权限）时在打开会话前抛 `workError("ABILITY_CONTRACT_VIOLATION", ...)`，不得静默继续；可选 MCP 未接线仅在提示词与 `abilityContext.contract` 中如实标记。
   - `abilityContext` 增加 `contract` 摘要，run card/结果写入沿用既有 abilityContext 字段。
4. `facet/acp-chat.js`（resident 运行时）：在 `#prepareAbilityTurn` 解析出 snapshot 后，用当前 `readOperatorAcpMcpServers` 的 server 名单构造 `mcpPlan`（`resolved` 行名 = 已配置服务器名），调用 `evaluateAbilityContract`；必需 MCP 缺失或权限缺失时返回结构化错误并在回合开始前失败（错误信息含 ability id、registryName、缺失原因，不泄露密钥）；将 `contract` 摘要放进返回 meta 并追加到 prompt；成功时原有行为保持不变。补 `facet/acp-chat.test.mjs` 测试（含 required MCP 存在/缺失两条路径）。
5. 更新 `docs/ability-layer.md` 记录契约字段、`required: true` 语义、权限评估入口与阻断错误码；补 `lib/ability-contract.test.js`、`facet/cli/work-session.test.mjs` 测试。

## Non-goals

- 不实现新的 MCP 工具级 RBAC 引擎（`allowTools` 仍作为声明信息展示/传递）；
- 不修改 `packages/facet-kernel` 的 manifest 不可变 digest 规则（`required` 等字段是 manifest 的一部分，变更即新版本）。

## Impact

- 新增 `lib/ability-contract.js` 与测试
- `lib/ability-context.js`、`lib/ability-runtime.js`（如需透传 contract 选项）
- `facet/cli/work-session.mjs`、`facet/acp-chat.js` 及对应测试
- `docs/ability-layer.md`