# Tasks

## 1. 解析 pack 上文（复用既有助手，纯函数优先）

- [x] 1.1 `scripts/tide-run-backlog.mjs` 的 `resolvePackContext`：借 `facet.preparePackTurn` → `{ acpSystemPrompt, acpMcpServers }`。
- [x] 1.2 技能物化：`preparePackTurn` 内已调 `materializePackTurn`（与 facet chat 同款），skills 落进 run worktree。
- [x] 1.3 单测：`acpPackMcpServers` 钉 wire 形、令牌不进非 header 字段、无 endpoint 的 ref 被丢、空输入容错；另有 chat e2e 验 `session/new` 真收到（见 3.3）。

## 2. `--runner acp` 注入

- [x] 2.1 spawn 前 `spec = localAcpSpawnSpec(harness,{cwd})`，再 `spawnSpec = {...spec, ...packCtx}`（仅当任务带 `--pack` 时）。adapter 的 `acpCreateMeta`/`session/new` 自动接上（未改 adapter）。
- [x] 2.2 无 `--pack` → 不注入（空），行为=今日。
- [x] 2.3 真机：`chat --harness doubao --pack` 与 `--harness claude --pack` 各真跑一轮。**关键实证**：claude 读 `_meta.systemPrompt.append`（答出 pack 角色「数智分身导师」）；**doubao 忽略 `_meta`**（答「我是豆包」，非角色）→ 已加 harness-aware 兜底：非 claude 把 pack systemPrompt 拼进 prompt 文本（`promptForHarness`），重测豆包 → 答「数智分身导师」。wire 形（systemPrompt+mcpServers）由 fake-ACP e2e（3.3）证。

## 3. `--runner facet`（facet chat）注入

- [x] 3.1 `facet/cli/facet.js`：`openAcpSession` 接受 `mcpServers`，spawnSpec 传 `acpSystemPrompt = capability.systemPrompt` + `acpMcpServers = acpPackMcpServers(capability.mcpServers, wgk 键)`。
- [x] 3.2 `buildPackSystemPrompt` 的 MCP 段改为真接入语义（"ACP 会话里这些 MCP 会真接入"）；banner 的 `mcpConnected` 参数区分 dsh 未接入 / acp 已接入。
- [x] 3.3 e2e 单测：`chat --harness acp --pack <localPack>` 用 fake ACP agent 抓 `session/new`，断言 `mcpServers[0]` 为 http 形含 Bearer、`_meta.systemPrompt.append` 含 persona。

## 4. 令牌纪律与诚实降级

- [x] 4.1 MCP Authorization 令牌来自 runner 已存的 wgk- 键（`loadCredentials().key`）；单测断言令牌只出现在 headers、不进其它字段。
- [ ] 4.2 MCP 令牌缺/不可达 → worker 起得来。**真机发现**：MCP 行确实被构造并随 session/new 发出（banner「MCP bogus——已接入」），但**当前本机无 agent 真正消费 HTTP MCP**——claude CLI 版本太旧（要 ≥2.1.328 才收 stdin MCP），doubao ACP 只支持 **stdio** MCP（拒 `type:"http"` 报 "Only stdio MCP servers are supported"）。故"令牌不可达仍起 worker"未能在真机通过：需要么升级 claude CLI（≥2.1.328）要么给 doubao 提供 stdio MCP，或 harness 不接受时降级丢 MCP 行让会话继续。记为**阻塞真机项**，非代码缺陷（wire 注入正确，消费端不支持）。
- [x] 4.3 单测：无令牌时 acpMcpServers 行 headers 为空但不丢 server。

## 5. 收口

- [x] 5.1 `openspec validate tide-acp-pack-context --strict` 通过。
- [x] 5.2 notes 落风险：大 systemPrompt 占上下文（沿用 PACK_PROMPT_SKILL_BUDGET）、MCP 不可达如实暴露、tide 卡多不带 packId 故默认零影响。
- [ ] 5.3 真机：带 pack 的 ACP 任务真跑——**persona 部分已证**：claude（原生 `_meta`）与 doubao（prompt 文本兜底）都答出 pack 角色「数智分身导师」（`turn ok · harness doubao/claude · pack digital-twin/mentor`）。**MCP 工具真调用未证**：当前本机无 agent 消费 HTTP MCP（见 4.2：claude CLI 旧、doubao 仅 stdio），故"worker 用 pack 的 MCP 工具做一步真调用"阻塞在消费端，非注入侧。
