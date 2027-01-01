# ability-host-mount Specification

## Purpose

让「方案只声明能力引用、能力自带工具面」这条链在运行时真正闭合：宿主把挂载快照里 ability 声明的
`mcpServers` 变成 `session/new` 里可用的 MCP 行，收窄走网关、端点不猜、一行不静默丢；并让工具面矩阵前三件
无承接的工具面有可挂的能力承接。

## ADDED Requirements

### Requirement: resident 会话 MUST 宿主代挂 ability 声明的 MCP 行

一轮对话准备阶段（`#prepareAbilityTurn`）解析出挂载快照后，宿主 MUST 把快照内各 ability 的
`manifest.mcpServers` 聚合为 MCP 行并入本回合的 `mcpPlan`，并 MUST 在 `session/new` 时把它们放入
`mcpServers`。同名 server 的 `allowTools` MUST 取并集；operator `mcp.json` / 显式行已有的同名 server
MUST 优先（ability 行让位）。契约评估 MUST 看到这些行（`required: true` 的声明在宿主代挂成功后不再
报 `mcp_unresolved`）。

#### Scenario: A1 ability 声明的 server 在无 operator 配置时进入 session/new

- **WHEN** 挂载一个 `mcpServers: [{registryName: "fd-erp-ledger-mcp", required: true, allowTools: [...], endpoint: "https://mcp.example/fd-erp-ledger-mcp/mcp"}]` 的 ability 并运行一次回合（operator `mcp.json` 指向不存在的文件，网关脚本经 `FACET_MCP_ABILITY_GATEWAY_SCRIPT` 提供）
- **THEN** 假 ACP agent 在 `session/new` 收到的 `mcpServers` 含该 name 的 stdio 行（`command` 为绝对 node 路径、`args` 含 `--allow query_balance,submit_proposal` 与 `--http-url https://mcp.example/...`、http harness 的行不带 `type`），回合契约 `ok: true`、`resolvedMcp` 含 `fd-erp-ledger-mcp`

### Requirement: 收窄必须真收窄，端点不许猜，丢行必须有原因

`allowTools` 非空的声明 MUST 经 `mcp-ability-gateway` 包成 stdio 行（网关不可用 -> `ability-gateway-unavailable`，
整面不得直发）；声明无端点时 MUST 先取声明里的 `endpoint`，没有则走与 spawn 相同的市场目录
`configTemplate.url`（不得复制占位 `Authorization`），仍无则 `no-endpoint`；多端点 `ambiguous-endpoint`；
传输层不可用（未知 harness / 缺桥）时所有行 MUST 进 `skipped` 且标记 `transport-*`，一行都不发。

#### Scenario: A2 纯函数对每种拒绝与兜底都给得出原因

- **WHEN** 对 `abilityMcpRows()` 跑 `facet/acp-ability-mcp.test.mjs`
- **THEN** 11 条断言全部通过：并集去重、网关收窄、stdio harness 带 `type`、网关不可用/无端点/operator 优先/多端点/整面无桥/市场目录兜底带 Bearer/整面带 Bearer/空快照零行

### Requirement: 工具面矩阵前三件必须有能力承接且声明真实工具面

按消费 pack 的 `allowTools` 并集与 registry 解析端点（`resolvedEndpoint`），MUST 发布并保持 stable：

- `quant-compute-core@1.0.0` -> `fd-quant` 53 件；
- `paper-trading-core@1.0.0` -> `fd-paper-trading` 19 件；
- `artifact-building@1.1.0` -> `wire-build-mcp` 16 件（保留 1.0.0 的 3 张技能卡）。

#### Scenario: A3 云端能力注册表可解析三件能力

- **WHEN** 查 `GET /api/abilities/quant-compute-core`、`/api/abilities/paper-trading-core`、`/api/abilities/artifact-building`
- **THEN** 版本分别为 1.0.0 / 1.0.0 / 1.1.0，`manifest.mcpServers[0]` 的 `allowTools` 分别为 53 / 19 / 16 件且都带 `endpoint`

#### Scenario: A4 工具面矩阵覆盖数上升

- **WHEN** 重跑 `python3 scripts/ability-tool-surface-matrix.py --out-dir docs/ability-portfolio`
- **THEN** `servers_with_ability` 由 11 升到 14、`servers_without_ability` 由 21 降到 18、`abilities` 由 58 升到 60；三件 server 的状态均为 `covered`
