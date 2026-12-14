# Spec Delta

## ADDED Requirements

### Requirement: 资源声明可以扩展，扩展项须带出处

角色对 `resources.skills` / `resources.mcpServers` 的声明 SHALL 允许两种形态：取 pack 已提供条目的子集（收窄），以及声明 pack 未提供的条目（扩展）。收窄 SHALL 无需额外说明；扩展条目 MUST 携带 `lineage`（指向演化来源，或显式 `origin: new`）。缺 `lineage` 的扩展 MUST 被结构化拒绝并点名字段与条目。

校验 SHALL 保持结构上的既有约束（名称格式、去重、引用的 MCP server 必须在 pack 的 `mcpServers` 里）——扩展只放开「必须在 pack 的 skills 清单内」这一条，MUST NOT 放开 MCP server 引用本身（server 是连接配置，不是可凭空声明的能力）。

#### Scenario: 收窄声明不需要出处
- **WHEN** 角色只声明 pack 已提供的 skills 的一部分
- **THEN** 校验通过，且该角色推导出的能力集合就是那部分

#### Scenario: 扩展声明缺出处被拒
- **WHEN** 角色声明 pack 未提供的 skill `foo` 且无 `lineage`
- **THEN** 校验失败，错误点名为 `resources.skills` 中的 `foo` 缺少 `lineage`

#### Scenario: 带出处的扩展通过
- **WHEN** 同一 `foo` 声明携带 `lineage: { from: "<source name>", at: "<iso time>" }`
- **THEN** 校验通过，且推导结果把 `foo` 标为 `origin=agent`

#### Scenario: MCP server 引用仍不可凭空声明
- **WHEN** 角色在 `resources.mcpServers` 里声明 pack 未提供的 server
- **THEN** 校验仍然拒绝——server 是连接配置而非可演化能力

### Requirement: 无法解析的能力声明必须被结构化报告

角色声明解析时，引用不存在或不可用的条目 MUST NOT 被静默丢弃。推导 SHALL 返回 `resolved` 与 `unresolved` 两段，`unresolved` 每项带 `{ name, reason }`，原因取闭集：`not-declared`（pack 与角色都没有）、`not-visible`（存在但可见性拒绝）、`server-unavailable`（MCP server 不可路由）。

#### Scenario: 引用不存在的 skill
- **WHEN** 角色声明 `foo`，而 pack 与角色自身都没有
- **THEN** `unresolved` 含 `{ name: "foo", reason: "not-declared" }`，`resolved` 不含 `foo`

#### Scenario: 能力被可见性挡住
- **WHEN** 角色声明 `bar`，该条目存在但 `visibility=private` 且当前调用方不在允许范围
- **THEN** `unresolved` 含 `{ name: "bar", reason: "not-visible" }`

#### Scenario: 空声明与未声明可区分
- **WHEN** 角色 `resources.skills` 是显式空数组
- **THEN** `resolved` 为空且 `unresolved` 为空，推导结果标记该维度为「显式无能力」而非「未声明」
