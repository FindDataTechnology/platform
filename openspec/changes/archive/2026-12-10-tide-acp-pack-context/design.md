# Design

## Context

See proposal.md — Why. The seams already exist; the gap is wiring:

- **ACP adapter 支持两层注入**（`agent-runner/harness/acp.js`）：
  - `acpCreateMeta(spawnSpec)` → `spawnSpec.acpSystemPrompt` 变成 `session/new _meta.systemPrompt = { append }`（persona 追加在 Claude Code preset 之后，不替换）。
  - `session/new { mcpServers }` ← `spawnSpec.acpMcpServers`（wire 形 `{type:"http", name, url, headers:[{name,value}]}`）。
- **serving 路径已实现物化 + 拼装**（复用对象）：
  - `agent-runner/compose-acp.js::acpMcpServers(names, registryClient, token)` —— names → http MCP 行，Authorization 走 registry 令牌。
  - `agent-runner/compose-acp.js::materializeAcpWorkspace({homeRoot, agentKey, entry, skillContents, harnessName})` —— 落技能到 ACP agent 的工作区。
  - `facet/cli/facet.js::materializePackTurn` + `buildPackSystemPrompt` —— pack → persona/skills/mcp.json/system-prompt.md 物化 + 拼 system prompt。
- **tide 派发没有用它们**：`tide-run-backlog.mjs:236-244` 裸 spawn，spawnSpec 只有 command/args/cwd/env。

## Goals / Non-Goals

**Goals**
- tide 派发（两种 runner）把任务所属 pack 的 `acpSystemPrompt`（persona+技能提示）和 `acpMcpServers`（真 MCP 连接）接进 spawn。
- `facet chat --harness acp --pack` 也真注入（不再"落盘不接")。
- 复用 `compose-acp.js` + `buildPackSystemPrompt`，不造第二份。

**Non-Goals**
- 不改 ACP 协议/适配器契约（接缝已在，本 change 只做"填值")。
- 不改 dsh 路径（dsh 有自己的 profile 物化，已工作）。
- 不新造 MCP 注册/令牌体系（沿用 registry 凭据）。

## D1. 任务 → pack 上文的解析

- 任务承载 pack 绑定：`task.packId` + `task.agentId`（tide 卡片字段；若卡片没带，从 `--pack`/`--agent` 派发参数补）。
- 解析 pack：`resolvePack(packRef)`（facet.js:3281 已有）→ manifest 的 agents/persona/skills/mcpServers/mcpTools。
- 产出两个 spawnSpec 字段：
  - `acpSystemPrompt = buildPackSystemPrompt({pack, agent, persona, skills, mcpTools, mcpServers, root})`（已存在）；
  - `acpMcpServers = acpMcpServers(mcpServerNames, registryClient, registryToken)`（已存在，names = pack manifest 的 mcpServers registryName 列表）。
- 技能：`materializeAcpWorkspace(...)`（serving 用）或在 facet chat 路径已由 `materializePackTurn` 落盘；tide 路径复用前者落进 run worktree 的 agent home。

## D2. 两种 runner 都注入

- **`--runner acp`**：spawn 前构造 `spec = localAcpSpawnSpec(harness, {cwd})`，再 `{...spec, acpSystemPrompt, acpMcpServers}` 传入 `AcpHarnessAdapter({spawnSpec: {...}})`。adapter 的 `acpCreateMeta` + `session/new` 自动接上。
- **`--runner facet`**：`facet chat --harness acp --pack <ref> --agent <id>`，chat 自身把物化出的 systemPrompt/mcpServers 传进它内部建的 ACP spawnSpec（见 D3）。
- 无 packId → 两个字段都不设（空/缺省），行为=今日。

## D3. facet chat 的 ACP 注入

- chat 已物化 `materialized.systemPrompt` 与 `pack.manifest.mcpServers`。建 ACP spawnSpec 时：
  - `acpSystemPrompt = materialized.systemPrompt`（persona+技能正文）；
  - `acpMcpServers = acpMcpServers(names, registryClient, token)` —— 需要 chat 能触达 registry 令牌（已有 registry 客户端/凭据链）。
- 删掉"本次本地会话未接入 MCP"的措辞，因为现在真接了；pack 无 MCP 时保持"未声明"。

## D4. 令牌纪律

- MCP 的 Authorization 令牌 = runner 的 registry 凭据（`acpMcpServers` 已有形），不落 pack manifest、不落代码、不进 prompt 文本。
- 无令牌 → headers 空（MCP 行仍成立，调用方自己 401 时如实报）。

## Risks / Trade-offs

- **注入大 systemPrompt 会占上下文**：`buildPackSystemPrompt` 已有 `PACK_PROMPT_SKILL_BUDGET` 预算（超预算的技能只给路径不给正文）。沿用。
- **MCP 连接失败会让 agent 少工具**：pack 声明了 MCP 但令牌缺/服务不可达 → agent 起得来但工具 401；需在 prompt 里如实标注"该 MCP 可能不可达"，不假装有工具（沿用现有 honesty 姿态）。
- **tide 任务没带 packId**：多数 tide 卡目前不带 pack——本 change 对它们零影响（不注入）。要享受注入，派发时给 `--pack/--agent` 或在卡上带 packId。

## Migration

纯增量：无 pack 绑定的派发行为不变。回滚=不传 packId 即回到今日裸 spawn。
