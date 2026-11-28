# Proposal

## Why

生产实测（cell `1da519d4c1c0bf89`，30 天、13887 个带 preset 的回合）显示，「请求排版」的主要成本不是技能、不是记忆，而是 **MCP 工具面**：

| 观测 | 数值 |
|---|---|
| 部署基线 profile 的 server 数 | 13 |
| 39 个工具的 schema 源码 | ≈ 23,000 tokens（每次请求的静态前缀） |
| 缓存前缀中位数 | 37,000 tokens；342 个回合 > 100k |
| 30 天内 context pressure + compaction | 96 + 103 次 |

按岗裁剪机制（`trimServersToFace` + `faceForPresetFromPacks`）**确实在工作**：178 个 member profile 里多数是 3–6 个 server。但它有一块结构性缺口——

**59 个已装包里 13 个声明了零个 MCP server**（`company-ceo`、`if-optimizer`、`ticket-triage` 等 24 个 persona）。`faceForPresetFromPacks` 对这类返回 `null`，而 `null` 在安全阀里意味着「不裁剪」——于是这些岗拿到**全部 13 个 server**。结果是：一个明确不需要任何工具的角色，为 39 个工具 schema 付了 23k token/回合。

实测有 48.3% 的回合跑在 ≥12 个 server 的面上，33.6% 在 ≤7 的面上。这不是「谁配错了」，而是**「这个角色不需要工具」和「这个角色没声明工具」被同一种解析结果表达了**。

## What Changes

- **区分「声明为空」与「未声明」**：包或自建 preset 显式声明 `mcpTools: {}`（或 `resources.mcpServers: []`）SHALL 被解析为「这个角色不加载任何 MCP server」，并被裁剪到基线里只保留记忆类服务；只有**完全未声明**才继续走「不裁剪」的安全阀。
- **注入面可观测**：`summarizeInjectionSurface` 已实现且有测试，但线上零条记录。合成期 SHALL 把「本次生效 server 数 / 技能根数 / 技能字节」写进日志与回合 detail，使「这个岗付了多少工具钱」成为可查事实。
- **server 名去重**：同一 cell 出现 `facet-market` 与 `facet-market-mcp` 这类同一服务的两个名字（`policy-brief` 因此有 32 个 server），合成期 SHALL 按服务身份去重并在日志里点名被合并的别名。
- **包分类补齐**：13 个包缺 `category`（占技能正文 43%），在筛选面里不可见。这是数据修正，不涉及运行时。

## Capabilities

### New Capabilities
- `injection-surface-accounting`: 合成期注入面的记账、日志、去重，以及「显式空声明」与「未声明」的区分。

### Modified Capabilities
- `pack-agent-scoping`: 工具面解析新增「显式空 = 不加载」语义；安全阀只在完全未声明时保留全量。

## Impact

- `dsh-profile.js` 的 `faceForPresetFromPacks` / `faceForPacks` 返回类型从 `null | face` 扩为 `null | {} | face`，调用点 `trimServersToFace` 需区分空对象。
- `lib/pack-manifest.js` 的 `effectiveMcpTools` 需要能表达「显式空」。
- `lib/injection-surface.js` 已有实现，只需接线。
- 前端：无；日志与回合 detail 新增字段。
- 不改执行、计费、权限；裁剪只会减少注入。
