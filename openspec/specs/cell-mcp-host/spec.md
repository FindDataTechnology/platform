# cell-mcp-host Specification（delta）

## Purpose

约束 cell 的卫星宿主 MCP 请求边界：每个 GET/POST 请求（含 SSE 流）SHALL 在有界时间内完成或以明确错误终止，不得无限期占用 cell 的 MCP 通道，且超时不得影响同 cell 的其它请求。

## Requirements

### Requirement: 卫星宿主请求超时

每个卫星宿主请求（GET 或 POST）SHALL 在一个有界时间内完成。该界 SHALL 足够覆盖正常请求的
多处耗时（正常工具调用 2–8 秒，SSE 握手流数秒），但 SHALL NOT 允许单个请求无限期占用 cell
的 MCP 通道。超时后 SHALL 返回明确错误（504 或连接终止），SHALL NOT 悬挂等待。

#### Scenario: 卫星子进程不响应时请求在超时后返回错误

- **WHEN** 一个卫星子进程在收到 tools/list 请求后不返回
- **THEN** 卫星宿主在有界时间内（默认 60 秒）返回错误
- **AND** 该 cell 的其它请求不受影响

#### Scenario: GET SSE 流被客户端长时间持有时超时关闭

- **WHEN** 调用方打开 GET SSE 流后长时间不关闭
- **THEN** 卫星宿主在超时后关闭该流
- **AND** 后续 POST 请求不受影响

#### Scenario: 正常请求不受超时影响

- **WHEN** 卫星子进程正常响应（< 10 秒）
- **THEN** 请求正常完成，不触发超时