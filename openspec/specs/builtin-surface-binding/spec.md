# builtin-surface-binding Specification

## Purpose
让一项平台内置功能的**入口**由 pack 声明驱动：pack 在 manifest `surfaces` 段声明它提供的 nav 入口与前端路由，宿主把「保留面（内核不可增删）+ 已安装 pack 的声明面」合并解析；入口的挂载随 pack 安装态变化，而实现体（后端服务与数据）不随入口移动。

## Requirements

### Requirement: pack 可声明入口面，宿主合并解析

一个 pack SHALL 能通过 manifest 的 `surfaces` 段声明它提供的入口面，字段至少含 `slug`、`container`、`i18nKey`、`route`，可选 `glyph`、`requires`。声明 SHALL 只是数据，MUST NOT 携带实现体（后端服务进程、数据存储）。

宿主 SHALL 把 nav 面解析为「内核保留面」与「已安装 pack 的声明面」的合并结果。内核保留面（如 `inbox`、`chat`、`settings`）MUST NOT 被任何 pack 增删。

#### Scenario: 装上声明面后入口出现

- **WHEN** 一个声明了 `container=nav, slug=knowledge` 的 pack 被安装
- **THEN** `registryFor("nav")` 的结果里出现该 slug 的条目
- **THEN** 该条目对应的前端路由（`route`）被挂载

#### Scenario: 卸下后入口消失（显示态契约）

- **WHEN** 该 pack 被卸载
- **THEN** nav 里不再出现该 slug
- **THEN** 该路由不再挂载（访问走既有 404/redirect 语义，不留幽灵路由）

> **「可装可卸」是显示态契约，不是生命周期契约。** 卸载只会撤下入口与路由挂载，MUST NOT 停止其后端服务或删除数据——这与既有 `console` 先例一致（console 是纯投影声明，卸载 = 丢声明行，本就不去停服务），也与「MCP 配置卸载不撤」一致。知识库的后端由 `server.js` 启动时 `registerKnowledgeRoutes(ctx)` 无条件接线，卸载 pack 后路由仍在进程内跑；这是**预期行为**，不是缺陷。实现方与验收方 MUST NOT 期待「卸了入口后端会停」。

#### Scenario: 保留面不被 pack 增删

- **WHEN** 任意 pack 声明一个与内核保留面同 slug 的 `nav` 面，或试图移除一个保留面
- **THEN** 解析保住保留面原样，该 pack 的声明被拒绝或忽略并如实记录

### Requirement: 声明面校验

pack manifest 的 `surfaces` 段 SHALL 通过 schema 校验：`slug` MUST 在既有公开 slug 集内（或经别名规范化后可达）、`container` MUST 在字段枚举 `nav`/`settings`/`agentsTabs` 内、同一 container 内 `route` MUST 唯一。未知键 MUST 在 section 内点名拒绝，沿用现有 section 严校验风格。

可声明的容器集合 SHALL 等于读面真正合并 pack 声明的集合（`MERGED_SURFACE_CONTAINERS`，当前只有 `nav`）。字段枚举内但不在该集合内的容器（如 `settings`、`agentsTabs`）MUST 在校验期被拒，错误码 `surfaces_container_unsupported`，并说明该声明会被忽略；MUST NOT 接受后静默丢弃。完全不在字段枚举内的容器沿用 `surfaces_bad_container`。

#### Scenario: 非法声明被拒

- **WHEN** 一个 pack 声明 `slug` 不在公开 slug 集、或 `container` 不在枚举内、或与已装 pack 的 `route` 冲突
- **THEN** 安装被拒并点名是哪条声明、哪处冲突（不是静默丢弃）

#### Scenario: 未合并的容器被拒

- **WHEN** 一个 pack 声明 `container=settings`（或 `agentsTabs`）的 surface
- **THEN** 校验以 `surfaces_container_unsupported` 拒绝并点名该容器，文案说明该容器暂不支持 pack 声明、声明会被忽略
- **THEN** 该声明不会进入读面，也不会以"发布通过即生效"的姿态被接受

### Requirement: 入口 pack 化不搬实现体

把一项内置功能做成「入口由 pack 声明」，MUST NOT 改变其后端服务归属与数据归属。数据的归属 SHALL 遵守既有 `fleet-platform-positioning`：可移植状态（如记忆内容）归用户根，pack 只声明 schema 与绑定，不带内容。

#### Scenario: 知识库入口 pack 化后后端不变

- **WHEN** 知识库（后端已是 `fd-knowledge` 包）的入口改为由 `packs/knowledge` 的 `surfaces` 声明驱动
- **THEN** 其 REST/MCP 后端仍由 `fd-knowledge` 提供，数据表位置不变
- **THEN** 本 change 只改变入口的挂载方式，不改变其服务与数据归属

### Requirement: 已声明面从已装 pack 行派生

宿主 SHALL 从「已安装 pack」的既有存储派生声明面，不新增第二份真源。已装 pack 以 `installed_packs` 表（per-cell SQLite，存 manifest 全文）为真源：宿主读每行 manifest 的 `surfaces` 段合并进 nav。安装一个声明了 `surfaces` 的 pack SHALL 使其入口出现，卸载 SHALL 使其消失；该行为与 pack 其余安装副作用（skills/persona/bot 行）解耦——只读 manifest 的 `surfaces` 段。

#### Scenario: 派生自既有 installed_packs，不新增真源

- **WHEN** 宿主需要「当前有哪些声明面」
- **THEN** 它从 `installed_packs` 各行的 manifest `surfaces` 段派生
- **THEN** MUST NOT 在 pack 安装流程里另建一张「声明面」表或另存一份清单（避免与 manifest 漂移）
