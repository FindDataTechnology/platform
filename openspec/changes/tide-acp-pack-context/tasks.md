# Tasks

## 1. 解析 pack 上文（复用既有助手，纯函数优先）

- [ ] 1.1 `scripts/tide-run-backlog.mjs`（或抽 `scripts/acp-pack-context.mjs`）：给定 `{packRef, agentId, cwd}` → `resolvePack` → 产出 `{ acpSystemPrompt, acpMcpServers }`：`acpSystemPrompt = buildPackSystemPrompt(...)`、`acpMcpServers = acpMcpServers(mcpNames, registryClient, token)`。纯逻辑可测。
- [ ] 1.2 技能物化：tide 路径用 `materializeAcpWorkspace(...)`（serving 同款）落进 run worktree 的 agent home；facet chat 路径沿用 `materializePackTurn` 产物。
- [ ] 1.3 单测：给一个声明 2 个 MCP + persona + 1 技能的假 pack，断言产出 acpMcpServers 长度=2、acpSystemPrompt 含 persona 与技能名、令牌不出现在文本里。

## 2. `--runner acp` 注入

- [ ] 2.1 spawn 前 `spec = localAcpSpawnSpec(harness,{cwd})`，再 `spawnSpec = {...spec, ...acpPackContext}`（仅当任务带 packId 时）。adapter 的 `acpCreateMeta`/`session/new` 自动接上（不改 adapter）。
- [ ] 2.2 无 packId → 不注入（空），行为=今日。
- [ ] 2.3 单测/真跑：派一个带 pack 的任务到豆包/千问 ACP，抓 `session/new` 的 params，断言含 systemPrompt.append 与 mcpServers 行（可用 `scripts/test-harness-adapter.mjs` 的 captured.spec 模式）。

## 3. `--runner facet`（facet chat）注入

- [ ] 3.1 `facet/cli/facet.js`：建 ACP spawnSpec 时传 `acpSystemPrompt = materialized.systemPrompt`、`acpMcpServers = acpMcpServers(pack 的 mcpNames, registryClient, token)`。
- [ ] 3.2 删掉 `buildPackSystemPrompt` 里"本次本地会话未接入 MCP"的措辞，改为真接入语义；pack 无 MCP 时保持"未声明"。
- [ ] 3.3 单测：chat --harness acp --pack 的 spawnSpec 含 acpMcpServers 与 acpSystemPrompt（stub ACP，抓 spec）。

## 4. 令牌纪律与诚实降级

- [ ] 4.1 MCP Authorization 令牌来自 runner registry 凭据（`acpMcpServers` 已如此）；断言 pack manifest / prompt 文本 / 源码无令牌。
- [ ] 4.2 MCP 令牌缺/不可达 → worker 起得来，prompt 标注该 MCP 可能不可用；不伪造工具结果。
- [ ] 4.3 单测：无令牌时 acpMcpServers 行 headers 为空但不报错。

## 5. 收口

- [ ] 5.1 `openspec validate tide-acp-pack-context --strict` 通过。
- [ ] 5.2 notes 落风险：大 systemPrompt 占上下文（沿用 PACK_PROMPT_SKILL_BUDGET）、MCP 不可达如实暴露、tide 卡多不带 packId 故默认零影响。
- [ ] 5.3 真机：一个带 pack 的 tide 任务经豆包 ACP 真跑，worker 能用 pack 声明的 MCP 工具做一步真调用，证据贴 notes。
