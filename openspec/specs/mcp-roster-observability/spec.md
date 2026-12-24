# mcp-roster-observability Specification

## Purpose
定义 `debug/toolRegistry` 的 `connectState` 观测面契约：报出的是"进程里实际挂载的 mcp-client 连接状态"，判据只能是 mcp-client 自己对 fiber 的认知，不能是注册表条目的命名。

## Requirements

### Requirement: connectState 必须按 server 名报出已挂载连接

`debug/toolRegistry` 的响应 SHALL 携带 `connectState`，以 `serverName` 为键，覆盖本进程内每一条已挂载的 mcp-client 连接。判定某条 fiber 是否属于 mcp-client MUST 使用 mcp-client 包自身的 `connectionStatusIn(fiber)`（`undefined` 即不属于）；MUST NOT 依据 cordis 注册表条目的 `name` 过滤，因为该字段是插件回调函数的函数名，不是包名。

#### Scenario: 注册条目按函数名注册

- **WHEN** cordis 注册表里某个条目的 `name` 是插件回调函数名（如 `installMcpRows`），其 `fibers` 中有 `config.serverName = "fd-commitment-registry"` 的一代，且 `connectionStatusIn` 对该 fiber 返回 `{ state: "connected" }`
- **THEN** `connectState` 含键 `fd-commitment-registry`，其 `state` 为 `connected`；不得因为条目名不等于 `@deepseek-ai/dsh-mcp-client` 而返回空对象

#### Scenario: 真机空报告的复现

- **WHEN** 某 cell 已挂载 10 条 mcp-client 连接（`byServer` 有 10 个 server 名），而 `connectState` 返回 `{}`
- **THEN** 视为观测面缺陷，验收判红：须以 registry 与 `connectState` 同时非空为准

### Requirement: connectState 不得混入非 mcp-client fiber

同一份报告 MUST 只包含 mcp-client 连接。`connectionStatusIn(fiber)` 返回 `undefined` 的 fiber（任何非 mcp-client 插件），以及没有 `serverName` 的 fiber，MUST 被跳过；不得为它们生成条目。

#### Scenario: 同一条目里混着别的插件 fiber

- **WHEN** 某注册条目下同时有 mcp-client fiber（`serverName = "fd-commitment-registry"`）与另一插件 fiber（其 `connectionStatusIn` 为 `undefined`）
- **THEN** `connectState` 只有 `fd-commitment-registry` 一个键

### Requirement: 读出行为与降级保持默认

`connectState` 的取值 MUST 保持既有形状：状态对象原样展开；`closure().closeConfirmed === false` 时附 `closeConfirmed: false`；`cleanupError` 存在时附字符串化后的 `cleanupError`。查询参数 `filter` SHALL 继续按 server 名子串收窄。整体读取抛错时 MUST 返回 `{ error: "connectState unreadable: …" }`，MUST NOT 让 `debug/toolRegistry` 整体失败。

#### Scenario: 读到一半出错

- **WHEN** `connectionStatusIn` 或注册表遍历抛异常
- **THEN** `connectState` 为 `{ error: "connectState unreadable: <message>" }`，`total` / `servers` / `byServer` / `matches` 照常返回
