## ADDED Requirements

### Requirement: Every MCP server has a startup budget

每个 `dsh-mcp-client` entry SHALL 携带 `startupTimeoutMs`（默认 3000ms，env `MCP_STARTUP_TIMEOUT_MS` 可调），约束该 server 的 resolve/connect/tools-list。超过预算的 server SHALL 不阻塞 cell 启动，按既有 reconnect 语义后台补挂或保持不可用，并在诊断中如实标注为启动超时。

#### Scenario: 死 server 不再拖垮唤醒
- **WHEN** 某个远端 MCP server 在此预算内无法完成握手
- **THEN** 该 server 被标记启动超时，cell 其余部分照常就绪，唤醒总时长不随该 server 的挂起而无限增长

#### Scenario: 健康 server 不受影响
- **WHEN** 某 server 在预算内正常连接
- **THEN** 其工具照常可用，行为与未设预算时一致

### Requirement: Startup timeout is truthful in diagnostics

因预算超时被放弃的 server MUST 在状态/日志中可辨识（计数与逐条原因），不得表现为「从未存在」。

#### Scenario: 超时可见
- **WHEN** 本轮唤醒有 N 个 server 超时
- **THEN** 唤醒记录 `mcp_timeout_count=N`，且每个超时 server 有一条带原因的诊断

#### Scenario: 未设预算时保持旧形状
- **WHEN** `MCP_STARTUP_TIMEOUT_MS` 明确关闭（或不写该字段）
- **THEN** 生成的 entry 与现状 byte-identical，回滚面成立
