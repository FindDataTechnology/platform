# Delta: harness-adapter

## ADDED Requirements

### Requirement: 回合暴露存活脉冲与协作式取消/重置控制面

适配器 SHALL 让一次回合暴露非文本的**存活脉冲**：模型思考、工具调用开始/更新、计划更新、context-window 更新都必须能以 `onPulse(source)`（或与文本 `onDelta` 等价的独立通道）通知调用方，且 MUST NOT 把脉冲混入助手文本。适配器 SHALL 提供**协作式取消**（`cancelTurn(sessionId)`：发出取消、不杀进程，由原回合以 `cancelled` settle）与**会话重置**（`reset`/`releaseSession(sessionId)`：忘掉该 context 的持久化会话 id，使下一次回合新建）。缺少任一能力时必须如实不报（`capabilities()` 中为 false / 方法不存在），MUST NOT 用空实现冒充。

#### Scenario: 思考与工具更新可作为脉冲

- **WHEN** 一个回合在首字节前只产生 `agent_thought_chunk`，或只产生 `tool_call` / `tool_call_update` / `plan` / `usage_update`
- **THEN** 适配器 MUST 通过脉冲通道通知调用方；助手文本 MUST 保持为空，不得把思考内容当正文

#### Scenario: 取消不杀进程

- **WHEN** 调用方在回合进行中调用 `cancelTurn(sessionId)`
- **THEN** 适配器 MUST 发出协作式取消并让原回合以 `stopReason: "cancelled"` settle；MUST NOT 在该调用里杀掉 runtime 进程

#### Scenario: 重置让下一次回合新建

- **WHEN** 调用方调用 `reset(sessionId)`（或 `releaseSession`）
- **THEN** 该 context 的持久化会话 id MUST 被遗忘；下一次 `turn` MUST 新建 agent 侧会话，而不是重挂旧会话

### Requirement: ACP 的会话重挂按 wire 宣告的能力门控并回报结果

ACP 适配器 SHALL 分开处理两种能力：`agentCapabilities.loadSession` 门控 `session/load`（会重放历史）；`agentCapabilities.sessionCapabilities.resume` 门控 `session/resume`（不重放）。MUST NOT 用 `loadSession` 的真假去决定是否发 `session/resume`。每次建立（新建或重挂）后，回合结果 MUST 携带 `resumed: "resume" | "load" | "new"`，供调用方判定上下文是否真的保住。

#### Scenario: 宣告 resume 才发 session/resume

- **WHEN** initialize 响应含 `sessionCapabilities.resume`
- **THEN** 适配器 MUST 用 `session/resume` 重挂，并在结果中回报 `resumed: "resume"`

#### Scenario: 只宣告 loadSession 时走 load 或新建

- **WHEN** initialize 响应只有 `loadSession: true`、没有 `sessionCapabilities.resume`
- **THEN** 适配器 MUST 发 `session/load`（接受历史重放被丢弃）或直接 `session/new`；MUST NOT 发 `session/resume`

#### Scenario: 重挂失败不得静默冒充

- **WHEN** `session/resume` / `session/load` 失败并 fallback 到新建
- **THEN** 结果 MUST 回报 `resumed: "new"`；适配器 MUST NOT 让调用方以为会话已保住
