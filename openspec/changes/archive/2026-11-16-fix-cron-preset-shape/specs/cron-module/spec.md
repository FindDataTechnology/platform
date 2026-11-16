## ADDED Requirements

### Requirement: 工具形状的 preset 在两个绑定入口都被拒

`cron.js` SHALL 在 `tool` 未给出时拒绝形如 `server::tool` 的 `preset`（字符串含 `::`），并 SHALL 对**创建**（`addJob`）与**改绑**（`updateJob`）两个入口施加同一份判据；SHALL NOT 把它静默归成 `persona` 目标。

- 两份判据 SHALL 是同一段代码（一个函数、两处调用），SHALL NOT 各写一份——创建面校死而编辑面绕过，正是这一族缺陷的常态。
- 判据 SHALL 只依赖 `::` 这一条硬事实：运行期 roster 的 persona id 只允许 `[a-z0-9-]`，`::` 在 persona id 里不是合法字符，因此不会误伤真实岗位（含点号形式的用户预设 id）。
- 拒绝 SHALL 发生在绑定那一刻，SHALL NOT 留到执行期（执行期只有一条 `Unknown agent preset: <id>`，与「这个岗位被停用了」逐字同形，读不出真因）。
- 错误文案 SHALL 点名该值并给出修法：工具引用要传 `tool` 而不是 `preset`，`prompt` 是工具的 JSON 参数。
- `tool` 已给出的路径 SHALL 保持现状：`targetType` 为 `tool`，`prompt` 必须是 JSON 对象；集群岗（`clusterId`）与 a2a（`agent`）SHALL NOT 受本判据影响。
- 一条已被拒绝的改绑 SHALL NOT 改动既有记录（判据在写入前生效）。

#### Scenario: 创建时 preset 写成工具引用且没带 tool

- **WHEN** 调用方以 `preset: "websearch::web_search"` 创建作业，且未给出 `tool`
- **THEN** 创建请求以结构化错误被拒
- **AND** 错误文案点名 `websearch::web_search` 并说明「工具引用应传 `tool`，`prompt` 是它的 JSON 参数」
- **AND** 平台不创建任何作业

#### Scenario: 改绑时把健康作业改成工具形状

- **WHEN** 对一条既有的 persona 作业调用 `updateJob`，只传 `preset: "websearch::web_search"`（不带 `tool`）
- **THEN** 改绑被拒，错误与创建面同形
- **AND** 既有记录保持原样（`preset` 与 `targetType` 都不变）
- **AND** 正确的改绑写法（传 `tool` 与 JSON `prompt`）照常生效，`targetType` 变为 `tool`

#### Scenario: 普通 id 与非 persona 目标不被误伤

- **WHEN** 调用方用 `preset: "policy-brief"` 或点号形式的 `user.preset-7`，或用 `agent` / `clusterId` 绑定
- **THEN** 与今天行为逐字相同，不新增任何拒绝
