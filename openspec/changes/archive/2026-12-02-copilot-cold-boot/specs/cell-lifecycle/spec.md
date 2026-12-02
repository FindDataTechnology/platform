## ADDED Requirements

### Requirement: 「可对话就绪」不依赖可选 MCP 全部就绪

cell 从唤醒到「可对话就绪」的判定 SHALL 只要求运行时本体与核心能力就绪；可选 MCP server 是否全部连上 MUST NOT 决定这一判定。就绪后仍未连上的 server SHALL 被如实呈现为未就绪/晚到，并在恢复后自动可用。

#### Scenario: 可选 server 未就绪时仍可对话
- **WHEN** 一个 cell 已就绪但若干可选 MCP server 尚在连接或已超时
- **THEN** 用户发送的提示被正常处理，回答不因这些 server 缺失而失败

#### Scenario: 就绪状态不来回翻转
- **WHEN** 可选 server 启动期超时后又恢复
- **THEN** 该 cell 的就绪状态保持稳定（不因工具补挂而上下抖动）

### Requirement: 唤醒分段必须覆盖 MCP 就绪

唤醒的观测 SHALL 至少包含：profile 准备、子进程启动、运行时握手、最后一批 MCP server 就绪、首个可见回合信号；每段 SHALL 记录耗时，并 SHALL 记录启动期声明数与「父进程可观测的不可达数」（HTTP 预检）；子进程内的单 server 超时 SHALL 在 cell 日志可得。系统 MUST NOT 只报告总耗时。

#### Scenario: 冷唤醒可归因
- **WHEN** 一次冷唤醒发生
- **THEN** 日志/观测面能读出各段耗时与 `mcp_unreachable`，可直接判断慢在运行时握手还是某个 server

#### Scenario: 不可达数量可观测
- **WHEN** 启动期有 server 超时
- **THEN** 该次唤醒的不可达 server 数量出现在分段记录中，而不是只散落在各自的告警日志里
