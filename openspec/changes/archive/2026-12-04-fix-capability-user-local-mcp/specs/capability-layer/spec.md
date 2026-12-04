## ADDED Requirements

### Requirement: 索引缺席 SHALL 报「未知」，只有显式停用才是「确定缺失」

MCP 引用的解析结果 SHALL 区分「未知」与「确定缺失」：

- 引用存在于 registry 索引且未停用 ⇒ resolved。
- 引用在已知本地绑定 roster（bundled / 平台内置）⇒ resolved。
- 索引条目**显式**标记 `enabled:false` ⇒ unresolved，原因 `server-unavailable`（确定缺失）。
- 索引可达但**缺席**，或索引不可达 ⇒ unresolved，原因 `local-unverified`（未知）。

系统 MUST NOT 把索引缺席呈现为「确定缺失」：市场进程（gateway）不持有每用户数据，
读不到用户 cell 的 `extension_configs`（用户本地安装的 MCP），缺席无法与「已删除」区分。

#### Scenario: 用户本地安装的 MCP 不被标成缺失

- **WHEN** pack 引用 `my-machine-mcp`，索引可达且不含该名，roster 也不含
- **THEN** 该引用进入 `unresolved`，`reason = "local-unverified"`，MUST NOT 是 `server-unavailable`

#### Scenario: 索引明确停用才算缺失

- **WHEN** 索引中存在该名且 `enabled = false`
- **THEN** `reason = "server-unavailable"`

#### Scenario: 索引不可达仍是未知

- **WHEN** 索引拉取失败（显式 null）
- **THEN** 非本地引用 `reason = "local-unverified"`，整体 `resolution = "unavailable"`

#### Scenario: 读面分开呈现两种状态

- **WHEN** pack 详情渲染未解析的 MCP 引用
- **THEN** `server-unavailable` 显示「已停用」，`local-unverified` 显示「无法确认（可能是本机安装的 MCP）」，五语齐全
