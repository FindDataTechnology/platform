# tide-acp-cdp-bridge delta

## ADDED Requirements

### Requirement: ACP stdio 桥必须声明 loadSession:false 并接受 session/new

`scripts/acp-cdp-bridge.mjs` MUST 作为 ACP stdio agent 运行：逐行 JSON-RPC 2.0（`\n` 分隔，stdin/stdout）。
收到 `initialize` MUST 回 `{protocolVersion:1, agentCapabilities:{loadSession:false}}`；
收到 `session/new {cwd, mcpServers}` MUST 回 `{sessionId}`（非空字符串，`crypto.randomUUID()` 即可）并记住 `cwd`；
收到 `session/set_config_option` MUST 回 `{}`（不校验 value）。

#### Scenario: facet 起桥做 initialize 并建会话

- **WHEN** facet 的 ACP 客户端发 `initialize {protocolVersion:1, clientCapabilities:{…}, clientInfo:{name:"facet-agent-runner",version:"1.0.0"}}`
- **THEN** 桥回 `result.protocolVersion === 1` 且 `result.agentCapabilities.loadSession === false`
- **AND** 随后 `session/new {cwd:"/tmp/x", mcpServers:[]}` 回非空 `result.sessionId`

#### Scenario: 未知方法要回 -32601

- **WHEN** 客户端发一个带 id 的未知方法（如 `session/resume`）
- **THEN** 桥回 `error.code === -32601`（不挂起、不静默丢包）

### Requirement: session/prompt 把文本转发给桌面端豆包通道并按 agent_message_chunk 回传

`session/prompt {sessionId, prompt:[{type:"text",text}]}` MUST 把所有 text 块拼接成一条消息，
经 transport 交给桌面端豆包（默认 `doubao sessions create --workspace <cwd> --runtime local --permission FullAccess --wait --timeout <T> --json -- <text>`），
把回复文本用 `session/update {sessionId, update:{sessionUpdate:"agent_message_chunk", content:{type:"text", text}}}` 通知发回，
最后回 `{stopReason:"end_turn"}`。

#### Scenario: fake transport 下 prompt 走通

- **WHEN** 以 `TIDE_ACP_CDP_TRANSPORT=fake`、`TIDE_ACP_CDP_FAKE_REPLY="pong"` 起桥，发 `session/prompt`
- **THEN** 客户端在响应前收到至少一条 `session/update` 的 `agent_message_chunk`，其 `content.text` 拼接等于 `"pong"`
- **AND** `session/prompt` 响应 `stopReason === "end_turn"`

#### Scenario: transport 失败要回 JSON-RPC error

- **WHEN** 子进程非 0 退出，或 stdout 不是可解析 JSON / 缺 `reply.text`，或超过 `TIDE_ACP_CDP_TIMEOUT_SEC`
- **THEN** `session/prompt` 回 `error {code:-32000, message}`，不得谎报 `end_turn`

### Requirement: session/cancel 要中止在跑子进程并回 cancelled

收到 `session/cancel`（notification 或带 id 请求）时，桥 MUST kill 正在跑的 transport 子进程，
被中断的 `session/prompt` MUST 回 `{stopReason:"cancelled"}`。

#### Scenario: cancel 打断长 turn

- **WHEN** `session/prompt` 尚未返回时客户端发 `session/cancel`
- **THEN** 子进程被杀、`session/prompt` 响应 `stopReason === "cancelled"`

### Requirement: 回归测试可红可绿

`scripts/test-acp-cdp-bridge.mjs` MUST 用 `TIDE_ACP_CDP_TRANSPORT=fake`（不碰 CDP、不碰真实豆包），
用 `node --test` 断言上述 initialize / session/new / prompt / unknown-method / cancel 五条（改前红、改后绿）。

#### Scenario: 改前必红

- **WHEN** 用尚无 `scripts/acp-cdp-bridge.mjs` 的树跑 `TIDE_ACP_CDP_TRANSPORT=fake node --test scripts/test-acp-cdp-bridge.mjs`
- **THEN** 断言失败

#### Scenario: 改后绿

- **WHEN** 实现落地后跑同一命令
- **THEN** 全绿；`node --check scripts/acp-cdp-bridge.mjs` rc=0；`openspec validate tide-acp-cdp-bridge --strict` 通过