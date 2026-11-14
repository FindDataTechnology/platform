## ADDED Requirements

### Requirement: 工具形状的 preset 必须在创建时被拒

`cron.addJob` SHALL 在 `tool` 未给出时拒绝形如 `server::tool` 的 `preset`（字符串含 `::`），以带修法的结构化错误答复调用方；SHALL NOT 把它静默归成 `persona` 目标。

- 判据 SHALL 只依赖 `::` 这一条硬事实：运行期 roster 的 persona id 只允许 `[a-z0-9-]`，`::` 在 persona id 里不是合法字符，因此本判据不会误伤真实岗位。
- 拒绝 SHALL 发生在创建时，SHALL NOT 留到执行期（执行期只有一条 `Unknown agent preset: <id>`，与「这个岗位被停用了」逐字同形，读不出真因）。
- 错误文案 SHALL 点名该值并给出修法：工具引用要传 `tool` 而不是 `preset`，`prompt` 是工具的 JSON 参数。
- `tool` 已给出的路径 SHALL 保持现状：`targetType` 为 `tool`，`prompt` 必须是 JSON 对象（既有校验）。
- 集群岗（`clusterId`）与 a2a（`agent`）路径 SHALL NOT 受本判据影响。

#### Scenario: preset 写成工具引用且没带 tool 时被拒

- **WHEN** 调用方以 `preset: "websearch::web_search"` 创建作业，且未给出 `tool`
- **THEN** 创建请求以结构化错误被拒
- **AND** 错误文案点名 `websearch::web_search` 并说明「工具引用应传 `tool`，`prompt` 是它的 JSON 参数」
- **AND** 平台不创建任何作业（重启后也不会出现一条每轮都失败的记录）

#### Scenario: 正确的工具岗写法照常

- **WHEN** 调用方以 `tool: "websearch::web_search"` 与 JSON 对象 `prompt` 创建作业
- **THEN** 作业照常创建，`targetType` 为 `tool`，与今天行为一致

#### Scenario: 普通 persona 与其它目标类型不被误伤

- **WHEN** 调用方用 `preset: "policy-brief"`（或 `agent`、`clusterId`）创建作业
- **THEN** 与今天行为逐字相同，不新增任何拒绝
