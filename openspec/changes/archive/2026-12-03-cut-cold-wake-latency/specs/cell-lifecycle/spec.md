## ADDED Requirements

### Requirement: 唤醒「可对话」不依赖可选 MCP 全部就绪

一个 cell 的唤醒「可对话」判定 SHALL NOT 要求可选的 MCP server 全部完成连接；MCP 就绪是唤醒分段的观测项，不是就绪门。可选 server 超时或晚到时，cell 仍 SHALL 进入可对话状态。

#### Scenario: 可选 server 慢不挡对话
- **WHEN** 一个 cell 从 `suspended` 冷启，部分可选 MCP server 仍在后台连接
- **THEN** 该 cell 已可接受并回应对话，不因这些 server 未就绪而保持 `suspended`

#### Scenario: 无任何可选 server 时照常
- **WHEN** 某 cell 本次唤醒没有任何可选 MCP server 或全部在预算内就绪
- **THEN** 就绪判定与可对话时机不受影响

### Requirement: 唤醒分段覆盖 MCP 就绪

唤醒的分段观测 SHALL 包含 MCP 就绪信息（最后就绪时间点与超时计数），使「唤醒慢在哪一段」可判。

#### Scenario: 慢在 MCP 可定位
- **WHEN** 一次唤醒的总时长主要消耗在 MCP 连接
- **THEN** 唤醒分段把该部分单列，运维无需逐 server 翻日志即可判定
