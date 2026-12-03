## Purpose

让一项平台内置功能的**入口**由 pack 声明驱动：pack 在 manifest `surfaces` 段声明它提供的 nav 入口与前端路由，宿主把「保留面（内核不可增删）+ 已安装 pack 的声明面」合并解析；入口的挂载随 pack 安装态变化，而实现体（后端服务与数据）不随入口移动。

## ADDED Requirements

### Requirement: pack 可声明入口面，宿主合并解析

一个 pack SHALL 能通过 manifest 的 `surfaces` 段声明它提供的入口面，字段至少含 `slug`、`container`、`i18nKey`、`route`，可选 `glyph`、`requires`。声明 SHALL 只是数据，MUST NOT 携带实现体（后端服务进程、数据存储）。

宿主 SHALL 把 nav 面解析为「内核保留面」与「已安装 pack 的声明面」的合并结果。内核保留面（如 `inbox`、`chat`、`settings`）MUST NOT 被任何 pack 增删。

#### Scenario: 装上声明面后入口出现

- **WHEN** 一个声明了 `container=nav, slug=knowledge` 的 pack 被安装
- **THEN** `registryFor("nav")` 的结果里出现该 slug 的条目
- **THEN** 该条目对应的前端路由（`route`）被挂载

#### Scenario: 卸下后入口消失

- **WHEN** 该 pack 被卸载
- **THEN** nav 里不再出现该 slug
- **THEN** 该路由不再挂载（访问走既有 404/redirect 语义，不留幽灵路由）

#### Scenario: 保留面不被 pack 增删

- **WHEN** 任意 pack 声明一个与内核保留面同 slug 的 `nav` 面，或试图移除一个保留面
- **THEN** 解析保住保留面原样，该 pack 的声明被拒绝或忽略并如实记录

### Requirement: 声明面校验

pack manifest 的 `surfaces` 段 SHALL 通过 schema 校验：`slug` MUST 在既有公开 slug 集内（或经别名规范化后可达）、`container` MUST 在枚举 `nav`/`settings`/`agentsTabs` 内、同一 container 内 `route` MUST 唯一。未知键 MUST 在 section 内点名拒绝，沿用现有 section 严校验风格。

#### Scenario: 非法声明被拒

- **WHEN** 一个 pack 声明 `slug` 不在公开 slug 集、或 `container` 不在枚举内、或与已装 pack 的 `route` 冲突
- **THEN** 安装被拒并点名是哪条声明、哪处冲突（不是静默丢弃）

### Requirement: 入口 pack 化不搬实现体

把一项内置功能做成「入口由 pack 声明」，MUST NOT 改变其后端服务归属与数据归属。数据的归属 SHALL 遵守既有 `fleet-platform-positioning`：可移植状态（如记忆内容）归用户根，pack 只声明 schema 与绑定，不带内容。

#### Scenario: 知识库入口 pack 化后后端不变

- **WHEN** 知识库（后端已是 `fd-knowledge` 包）的入口改为由 `packs/knowledge` 的 `surfaces` 声明驱动
- **THEN** 其 REST/MCP 后端仍由 `fd-knowledge` 提供，数据表位置不变
- **THEN** 本 change 只改变入口的挂载方式，不改变其服务与数据归属
