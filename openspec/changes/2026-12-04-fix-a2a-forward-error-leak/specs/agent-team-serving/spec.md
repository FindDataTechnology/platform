## ADDED Requirements

### Requirement: 网关转发失败不回执行体地址

团队端点的网关转发跳（a2a 调用门与申请门）在执行体不可达时，SHALL 向调用方返回通用错误体
`{"error":{"code":"internal_error","message":"Cell unavailable"}}`，其状态码与错误键语义保持不变；
响应体 MUST NOT 含执行体回环地址、端口或其他传输细节。具体失败 MAY 仅在服务端日志中出现，
且 `host:port` 已脱敏为 `<host:port>`。

#### Scenario: 转发失败响应体通用

- **WHEN** 一次团队 a2a 调用因执行体端口拒绝连接（`ECONNREFUSED 127.0.0.1:<port>`）失败
- **THEN** 响应状态为 502，错误体为 `{"error":{"code":"internal_error","message":"Cell unavailable"}}`
- **AND** 响应体不含 `127.0.0.1:<port>` 或任何执行体地址

#### Scenario: 细节仅以脱敏形式进入日志

- **WHEN** 同一次连接失败被记录
- **THEN** 日志点名失败类型（如 `ECONNREFUSED`）
- **AND** 执行体地址只以 `<host:port>` 形式出现
