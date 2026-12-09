# Proposal

## Why

tide 用 ACP 派发任务（`tide-run-backlog --runner acp` / `--runner facet`），但**派出去的 worker 不带它所属 pack 的上下文**：

- **`--runner acp`**（豆包今天走这条）：spawn 只传 `{command,args,cwd,env}`（`scripts/tide-run-backlog.mjs:238`），`spawnSpec.acpMcpServers` 未设 → ACP adapter 在 `session/new` 发 `mcpServers: []`（`agent-runner/harness/acp.js:485`）；没有 systemPrompt/persona 注入。**等于裸 harness**，只有用户级全局已装的 MCP/skill，不是这个任务所属 pack 的。
- **`--runner facet`**（`facet chat --harness acp --pack`）：`materializePackTurn`（`facet/cli/facet.js:3369`）把 persona/skills/mcp.json **物化到磁盘**，`buildPackSystemPrompt` 把 persona+技能正文拼成 system prompt——但对 MCP 明说"**本次本地会话未接入 / 你没有这些工具**"（facet.js 的 mcpServers 段）；且 systemPrompt **没有**作为 `_meta.systemPrompt.append` 喂进 ACP 会话，只停在磁盘文件。

而适配器**两层接缝都现成支持**：
- `spawnSpec.acpSystemPrompt` → `session/new _meta.systemPrompt.append`（`acp.js::acpCreateMeta`，persona 注入，已工作）；
- `spawnSpec.acpMcpServers` → `session/new { mcpServers: [...] }`，wire 形 `{type:"http", name, url, headers:[...]}`（`acp.js:485,530`）。

且 serving 路径**已完整实现**这套物化 + MCP 拼装：`agent-runner/manager.js:2318,2448` 用 `compose-acp.js::acpMcpServers(names, registryClient, token)` 从 descriptor 的 MCP 列表 + registry 令牌生成 `acpMcpServers`，`materializeAcpWorkspace` 落技能。**tide 派发只是没用它**——这才是断缝。

后果：tide 派出的 agent 干活时"不知道自己是谁、有什么技能、能连哪些 MCP"，靠 prompt 文字硬凑；需要 MCP 工具的任务（取证、检索、调数据源）在派发态根本没工具。

## What Changes

- **tide 派发接 pack 上下文**：派发前解析任务的 `packId/agentId` → 得到该 pack 的 persona、skills、mcpServers/mcpTools；用 serving 同一套 `compose-acp.js` 助手物化 + 生成 `acpMcpServers`，注入 spawnSpec（`acpMcpServers` + `acpSystemPrompt`）。
- **`facet chat --harness acp --pack` 也真注入**：把已物化的 systemPrompt 作为 `_meta.systemPrompt.append`、把 pack 的 mcpServers 作为 `session/new mcpServers` 喂进 ACP 会话（现在只落盘不注入）；MCP"未接入"的措辞随真接入消失。
- **复用而非新造**：`acpMcpServers`、`materializeAcpWorkspace`、`buildPackSystemPrompt` 都已存在，本 change 把它们接到 tide/chat 的 ACP spawn，不写第二份物化/拼装逻辑。
- **token 纪律沿用**：MCP 的 Authorization 令牌走 runner 的 registry 凭据（`acpMcpServers` 已有），不落 pack、不落代码。

## Capabilities

### New Capabilities
- `tide-acp-pack-context`: tide 经 ACP 派发时的 pack 上下文注入——把任务所属 pack 的 persona（systemPrompt.append）与 MCP 连接（session/new mcpServers）接到 worker 会话，技能按 serving 同一物化纪律落地。

### Modified Capabilities
（无独立 spec 改动；`harness-adapter` 契约已支持这两个接缝，本 change 只补"谁去填"。）

## Impact

- 修改：`scripts/tide-run-backlog.mjs`（两种 runner 都注入 acpSystemPrompt + acpMcpServers；从 pack 解析）、`facet/cli/facet.js`（chat 的 ACP spawn 传 `acpSystemPrompt`/`acpMcpServers`，复用物化产物）。
- 复用：`agent-runner/compose-acp.js::acpMcpServers` / `materializeAcpWorkspace`、`buildPackSystemPrompt`。
- 配置：MCP 令牌来自 runner registry 凭据；pack 未声明 MCP → 空数组（今日行为）。
- 兼容：无 pack 绑定的任务 → 不注入（今日行为），零回归。
