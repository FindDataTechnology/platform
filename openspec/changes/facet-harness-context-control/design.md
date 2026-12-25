# Design: facet-harness-context-control

## D1. Harness 启动参数由 catalog 声明，不按 harness 写特例

`server/acp-local-harnesses.js` 已经按 `execute.acpArgs` 透传启动参数；问题只在 catalog 漏声明：
`opencode` 需要 `acp` 子命令（`opencode --help` 明确 `opencode acp start ACP server`）。
因此补 `"acpArgs": ["acp"]`，并加 `lib/harness-catalog.test.js` 用例与真实探针验证：
`localAcpSpawnSpec("opencode")` 的 args 以 `acp` 开头，且初始化能拿到 sessionId。

## D2. 握手元数据与缓存

ACP `session/new` 返回的 `configOptions` 是当前协议里最完整的模型/思考/模式选项来源（claude-code 0.115.1、codex-acp 0.16.0、
opencode 1.17.3 均实测返回）。旧的 `models: {currentModelId, availableModels}` 仍兼容归一成 `{id:"model", category:"model", ...}`。

- 规范化函数 `normalizeConfigOptions(raw)`：只保留有 id 的 select 项，options 取 `{value,name,description}`（value 必须字符串；description 截断 200 字符；单配置最多 300 项以防 opencode 大列表膨胀）。
- `record.agentInfo = {name,title,version}`（initialize）；`record.configOptions = normalize...`；`record.modes = session/new.modes`（保留 currentModeId/availableModes 摘要）。
- `record.model` 从 model 配置项当前值同步；`record.effort` 从 `thought_level` 配置项当前值同步。
- 每次握手成功后调用 `rememberHarnessMeta(storeDir, harnessId, {agentInfo, configOptions})` 写 `<storeDir>/harness-meta.json`；
  `/harnesses` 读取缓存并返回 `modelOptions`（真实 value/name/description）、`configOptions` 摘要、`agentInfo`、`version`。
- 没有缓存的 harness 回退到静态 `MODEL_HINTS`（更新为当前真实值；opencode 不伪造静态列表，显示默认模型直到首次握手）。

## D3. 会话内模型/思考切换

- `AcpChatSession.setConfigValue(configId, value)`：
  1) `ensureStarted()`；2) 在 `record.configOptions` 找到 configId，value 必须在 options 中（否则 `CONFIG_VALUE_INVALID` 400）；
  3) 发 `session/set_config_option {sessionId, configId, value}`；
  4) 用响应里的 `configOptions`（若有）更新记录，否则本地把该配置 currentValue 置为 value；
  5) 同步 `record.model`/`record.effort`，persist，返回 `{agentInfo, configOptions, modes, model, effort}`。
  - 若记录无 configOptions 或找不到 configId：返回 `CONFIG_OPTION_UNSUPPORTED` 409，不重启进程、不清空会话。
  - `session/set_config_option` 返回 JSON-RPC method not found 时同样归一成 `CONFIG_OPTION_UNSUPPORTED`。
- `POST /api/acp-chat/sessions/:id/config`：body `{configId, value}`；会先 load/getLiveSession；返回配置快照。
- 首轮握手应用草稿：在 `session/new` 后调用 `applyPendingConfig`，对 `record.model` 与 `record.effort` 逐项检查：
  若 Agent 当前值与记录值不同且记录值在 options 内，就调用 `session/set_config_option` 应用。
  注意 `record.model` 为 null 时直接采用 Agent 的 currentValue（这样“默认模型”也会显示真实模型名）。
  doubao 的模型/effort 仍走 argv（`localAcpSpawnSpec`），若它返回 configOptions 也会被同步。
- 前端 `handleModelChange` / `handleEffortChange`：
  - 有活动会话：调用 `updateAcpSessionConfig`，成功用返回 configOptions 更新 `configOptionsBySession` 与 session.model/effort；失败 `setNotice`，**不**调用 clearToDraft。
  - 草稿：写 `localStorage`（按 harness），保存到 `model`/`effort` state，随 `createAcpSession` 传入。
- `runTurn` 开始时把 `this.record.model` / `this.record.effort` 写入 turn；如果中途切模型，后续回合记录新值。

## D4. 上下文显示与控制

- 上下文用量：已有 `usage_update` → `record.contextUsage` 持久化。前端根据 used/size 算百分比：
  `<75%` 正常；`≥75%` 琥珀警告；`≥90%` 红色危险；进度条宽度 clamp 0-100%；只有 cost 显示成本；都没有时显示「上下文未上报」。
- 上下文面板（无第三方 popover，用 state + 绝对定位面板）：展示 used/size/百分比/成本/更新时间、规则注入摘要、活动规则数（调 `listAcpPublishedRules(cwd)`）、
  「自动注入已发布规则」toggle（默认开）、compact 按钮（仅当 activeCommands 包含 `compact` 或 `/compact` 时可用）、「新开上下文」按钮。
- `POST /api/acp-chat/sessions/:id/context` body `{injectPublishedRules: boolean}`：写 `record.contextControls.injectPublishedRules` 并持久化；返回 `{id, contextControls}`。
- `runTurn`：
  - `record.contextControls?.injectPublishedRules !== false` 时才读取并注入 active 规则。
  - 记录 `turn.contextMeta = { publishedRules: activeRules.length, mentions: mentions.map(path), attachments: attachments.length }`（关闭注入时 publishedRules=0）。
  - `publicTurn` 输出 `contextMeta`；`publishedRules` 保持已有字段兼容。
- compact：前端点击时直接把 `/compact` 作为本轮文本发送（通过 `handleSend("/compact")` 增加可选参数），不伪造客户端压缩；
  若 activeCommands 未声明 compact，按钮禁用并显示「当前 Harness 未声明 compact 命令」。
- 回合元信息：TurnView 在 usage 行旁展示 `model`（若轮次有）与 `contextMeta` 摘要（规则 n / 引用 n / 附件 n），旧记录无该字段不显示。

## D5. Context 检查器与智能体可读快照

- 快照结构由 `facet/acp-chat.js` 纯函数构造：`buildTurnContextManifest`、`buildSessionContextSnapshot`、`formatContextSnapshotMarkdown`，schemaVersion=1。
- `runTurn` 在构造 `prompt = buildPromptBlocks(...)` 后立即写 `turn.contextManifest` 并 persist，记录实际发送的完整 ACP blocks（媒体 base64 不复制进快照，仅记字节数）。
- `sections` 固定三段：`rules`（Facet 注入的已发布规则原文）、`user`（用户消息）、`attachments_mentions`（额外 ACP content blocks）；
  每段记录 bytes/chars 与显式标注粗估的 `estimatedTokens`（CJK 1 字≈1 token、其余 4 字符≈1 token；图片/音频不估算，仅记 mediaBlocks）；
  `totals` 记录 blocks/bytes/chars/extraBlocks/estimatedTokens/estimatedTokensComplete/estimateMethod/mediaBlocks，`promptHash` 为 `JSON.stringify(prompt)` 的 sha256。
- 握手保存 `record.handshake = {protocolVersion, authMethods}`，旧记录缺省为 null；快照的 `harness` 聚合 agentInfo/protocolVersion/authMethods/capabilities/modes/configOptions/availableCommands/transport/source。
- 读取接口 `GET /api/acp-chat/sessions/:id/context`：
  - 默认 JSON；`?format=markdown` 或 `Accept: text/markdown` 返回 Markdown。
  - `links.json/markdown` 为相对 API 路径，UI 用 `window.location.origin` 拼成绝对地址；本地 loopback 复用当前 Facet 身份，远端需登录。
  - `contextWindow` 同时输出 `usedTokens/sizeTokens/freeTokens/overTokens/percent/level`，`breakdown` 输出 `captured/measured/updatedAt/cost/facets/note`：
    `facets` 按 `rules` / `user` / `attachmentsMentions` 给出估算 tokens、`visibleEstimatedTokens` 与 `unattributedTokens`（明确标注为 Harness 内部/历史/工具/缓存，ACP 不细分），`visible` 保持 false 表示 Harness 内部细目不可见；
  - `contextWindow.diagnostics` 由确定性规则生成容量（75%/90% 阈值）、规则注入/附件过重、未细分占主导、估算超过 used、媒体未估算、旧回合等诊断建议；Markdown 同步输出 Context Usage、Unattributed 与 Diagnostics，供智能体读取同一口径。
  - 旧回合降级：`captured=false`，只回填 userText 预览、规则数、模型等可回溯字段，规则原文/字节数/hash 保持空并提示未保存；统计侧仅展示用户消息粗估，规则/附件归入未细分并给 LEGACY_TURN 诊断。
- 前端 `AcpContextInspector.tsx` 独立组件：顶部新增「上下文统计」仪表板（参考 OpenCode / Claude Code 的 context 分类视图：大号百分比 + used/size + 空闲 + 费用/更新时间 + 堆叠占比条与 75%/90% 阈值刻度 + 分类明细表 + 本轮发送粗估 + 统计口径折叠 + 诊断建议），其下依次为智能体可读出口、发给 Harness 的 Prompt + Timeline、Harness 申报能力、已发布规则注入；
  `AcpChatView` 右侧 dock 增加 `contextPanelMode: settings | inspector`，保留原 `acp-context-panel` 与全部设置 testid；头部 `acp-context-inspector-toggle` 直达，设置面板底部可切换。
- 刷新/切换回合只读快照，不写会话、不调用 Harness；回合结束或 streaming 状态变化时由 `refreshKey` 自动刷新。

## D6. 兼容性

- 旧会话 JSON 无 `configOptions`/`agentInfo`/`contextControls`：safeLoadRecord 给默认空值，不迁移、不崩溃；打开旧会话时头部沿用 session.model 与 `/harnesses` 缓存。
- 旧测试 fake ACP `session/new` 只返回 `{sessionId}`：新字段可为空；`session/set_config_option` 测试用新 fake 分支验证。
- 现有 stage5–9 Playwright 种子记录缺新字段时 UI 仍正常渲染；`acp-context-usage` testid 保留在上下文 pill 上，避免回归断。

## 验证

- `node --test lib/harness-catalog.test.js facet/acp-chat.test.mjs facet/web/src/lib/acp-chat-client.test.mjs`
- `./node_modules/.bin/biome check ...`
- `npm --prefix facet/web run build`
- 本地 3220：`node /tmp/facet-local-stack/test-acp-context-inspector.mjs`（Context 统计仪表板、分类/空闲/诊断、智能体 JSON/Markdown 同口径、Prompt、旧回合降级、复制、面板切换）
- 本地 3220：`node /tmp/facet-local-stack/test-acp-stage10.mjs`（种子会话 + 真实 claude-code / codex / opencode 握手与 live config 切换）
- 回归 `stage5`…`stage9`、`test-acp-ui-registry.mjs` 全绿。