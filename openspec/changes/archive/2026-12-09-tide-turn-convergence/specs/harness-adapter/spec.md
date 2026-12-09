# Delta: harness-adapter

## ADDED Requirements

### Requirement: 未知的 update/stream-json 子类型静默跳过，不逐行打印、不升级为回合失败

ACP 适配器（`agent-runner/harness/acp.js`）对 `session/update` 中未知的 `sessionUpdate` 子类型 SHALL 静默跳过：MUST NOT 逐行打印、MUST NOT 抛错、MUST NOT 因此把回合记为失败；已知子类型（`agent_message_chunk` / `usage_update` / `tool_call` / `tool_call_update` 等）的处理 MUST 保持不变。适配器托管子进程的 stderr 时，agent 自身对未知 stream-json 子类型（如 `type:"system", subtype:"thinking_tokens"`）的 `Unexpected case` 告警 SHALL 按子类型计数并至多首次告警一次，MUST NOT 逐行放大；其余 stderr 行 SHALL 照旧转发，不得静默真实错误。

#### Scenario: thinking_tokens 不产生逐行噪声

- **WHEN** agent 在流中发出 `thinking_tokens` 子类型并在 stderr 打印对应 `Unexpected case` 行
- **THEN** 该轮文本、`stopReason`、usage 与工具事件照常产出，日志中不出现逐行的 `Unexpected case`，未知子类型只被计数

#### Scenario: 已知事件处理不变

- **WHEN** 同一轮同时携带 `agent_message_chunk`、`usage_update` 与 `tool_call` 更新
- **THEN** 文本、上下文窗口、工具事件与注入未知子类型前完全一致
