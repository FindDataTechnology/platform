# facet-steward-team Specification

## Purpose

平台层 fd-memory（永忆）与知库（OKF wiki + server/library-mcp.js）已上线，Tide 七岗位也有 memory-scopes.json、岗位令牌与 acp-obligations 挂载；但主理人团队 packs/facet-steward-team/manifest.json 五个岗位的 resources.mcpServers 全是 []，manifest 与官方种子没有 memory 声明、没有 mcpServers 声明；scripts/steward-duty-run.mjs 起 ACP 回合时也没注入岗位令牌，平台义务 MCP 门（无令牌不出行）永远不满足。

## ADDED Requirements

### Requirement: 主理人团队值守岗位接通永忆与知库

主理人团队 SHALL 把五岗值守接通平台永忆（fd-memory）与知库（fd-knowledge）：pack manifest 与官方种子 MUST 声明合法 `memory` 五轴块与顶层 `mcpServers`（`fd-memory`、`fd-knowledge`），五岗 `agents[].resources.mcpServers` MUST 只引用已声明的 `registryName`；值守运行器 MUST 按 `d/facet-steward-team/<agent>` 解析岗位令牌并在 ACP 会话 env 注入令牌，使 `facet/cli/acp-obligations.mjs` 挂载 fd-memory 与 library；轮前 recall 到的记忆/知识 MUST 有界注入 duty prompt，轮后只对契约通过且 `healthy|issue` 的报告写永忆页并记录 `memory` 元数据。缺令牌或服务不可达 MUST 降级为 `skipped` 并如实写入报告，MUST NOT 伪造已挂载或已写入，MUST NOT 阻断只读值守。

#### Scenario: pack 与种子声明合法且一致
- **WHEN** 校验 `packs/facet-steward-team/manifest.json` 与 `docs/fleet-templates/facet-steward-team.seed.json`
- **THEN** 两份都含 `memory`（`store.home="fleet"`、`read.scope="own+shared"`、`read.budget=1200`、`write.authority="private"`、`process` 合法）与顶层 `mcpServers` 的 `fd-memory`/`fd-knowledge` 声明；五岗 `resources.mcpServers` 只引用这两个 `registryName` 且全被动无 cadence 保持不变；`node scripts/test-facet-steward-team.mjs` 通过

#### Scenario: 有岗位令牌时 ACP 会话挂上永忆与知库
- **WHEN** 以存在的 `planner` 岗位令牌运行一轮 `steward-duty-run --duty tide-watch --harness doubao`
- **THEN** 传给 ACP 会话的 env 含该 harness 对应的 `YONGYI_TOKEN_DOUBAO`/`FACET_MEMORY_TOKEN`，`acp-obligations` 判定 `wired` 含 `fd-memory` 与 `library`；报告 `memory.wired=true` 且 `memory.role="planner"`

#### Scenario: 无令牌或服务不可达时如实降级
- **WHEN** role-tokens 文件缺失/角色无令牌，或 fd-memory/知库请求失败
- **THEN** 报告 `memory.wired=false` 或 `memory.skipped` 含明确原因（如 `no-role-token` / `memory-unreachable`），prompt 不出现伪造的记忆内容，round 仍按契约判词退出 0/3/4 且不受影响

#### Scenario: 轮前 recall 有界注入、轮后只记录有效判词
- **WHEN** 轮前 recall 返回若干值守记忆与知识条目，且本轮判词契约通过为 `issue`
- **THEN** prompt 含不超过 `read.budget` 字符的“已有记忆与知识”段；报告落盘后向永忆写入一条含 reportPath/status/summary 的页，报告 `memory.written=true`；若判词是 `unknown` 或契约未通过则不调用写入

#### Scenario: `--no-memory` 显式关闭
- **WHEN** 运行 `steward-duty-run --duty tide-watch --no-memory`
- **THEN** 不 recall、不注入令牌、不写永忆，报告 `memory.wired=false` 且 `reason="disabled-by-flag"`，其余行为与既有测试一致