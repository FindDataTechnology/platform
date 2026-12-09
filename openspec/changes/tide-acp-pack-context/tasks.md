# Tasks

## 1. 解析 pack 上文（复用既有助手，纯函数优先）

- [x] 1.1 `scripts/tide-run-backlog.mjs` 的 `resolvePackContext`：借 `facet.preparePackTurn` → `{ acpSystemPrompt, acpMcpServers }`。
- [x] 1.2 技能物化：`preparePackTurn` 内已调 `materializePackTurn`（与 facet chat 同款），skills 落进 run worktree。
- [x] 1.3 单测：`acpPackMcpServers` 钉 wire 形、令牌不进非 header 字段、无 endpoint 的 ref 被丢、空输入容错；另有 chat e2e 验 `session/new` 真收到（见 3.3）。

## 2. `--runner acp` 注入

- [x] 2.1 spawn 前 `spec = localAcpSpawnSpec(harness,{cwd})`，再 `spawnSpec = {...spec, ...packCtx}`（仅当任务带 `--pack` 时）。adapter 的 `acpCreateMeta`/`session/new` 自动接上（未改 adapter）。
- [x] 2.2 无 `--pack` → 不注入（空），行为=今日。
- [ ] 2.3 真机：派一个带 `--pack` 的任务到豆包/千问 ACP，抓 `session/new` 的 params，断言含 systemPrompt.append 与 mcpServers 行 —— chat 路径的等价断言已用 fake ACP 端到端验（3.3）；tide raw-acp 真机待集群/真 ACP 跑一轮。

## 3. `--runner facet`（facet chat）注入

- [x] 3.1 `facet/cli/facet.js`：`openAcpSession` 接受 `mcpServers`，spawnSpec 传 `acpSystemPrompt = capability.systemPrompt` + `acpMcpServers = acpPackMcpServers(capability.mcpServers, wgk 键)`。
- [x] 3.2 `buildPackSystemPrompt` 的 MCP 段改为真接入语义（"ACP 会话里这些 MCP 会真接入"）；banner 的 `mcpConnected` 参数区分 dsh 未接入 / acp 已接入。
- [x] 3.3 e2e 单测：`chat --harness acp --pack <localPack>` 用 fake ACP agent 抓 `session/new`，断言 `mcpServers[0]` 为 http 形含 Bearer、`_meta.systemPrompt.append` 含 persona。

## 4. 令牌纪律与诚实降级

- [x] 4.1 MCP Authorization 令牌来自 runner 已存的 wgk- 键（`loadCredentials().key`）；单测断言令牌只出现在 headers、不进其它字段。
- [ ] 4.2 MCP 令牌缺/不可达 → worker 起得来，prompt 标注该 MCP 可能不可用；不伪造工具结果。（令牌缺 → 空 headers 已实现；不可达的运行时标注待真机）
- [x] 4.3 单测：无令牌时 acpMcpServers 行 headers 为空但不丢 server。

## 5. 收口

- [x] 5.1 `openspec validate tide-acp-pack-context --strict` 通过。
- [x] 5.2 notes 落风险：大 systemPrompt 占上下文（沿用 PACK_PROMPT_SKILL_BUDGET）、MCP 不可达如实暴露、tide 卡多不带 packId 故默认零影响。
- [ ] 5.3 真机：一个带 pack 的 tide 任务经豆包 ACP 真跑，worker 能用 pack 声明的 MCP 工具做一步真调用，证据贴 notes。
