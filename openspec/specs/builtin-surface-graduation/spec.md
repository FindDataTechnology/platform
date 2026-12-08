# builtin-surface-graduation Specification

## Purpose
定义「把一项平台内建功能的入口迁到 pack 声明」时必须遵守的四条规则。这些规则在知识库首切（`pack-declared-builtin-surfaces`）里以 tasks 注释与事后补记的形式出现；本能力把它们固化为可校验的要求，供永忆、智语及其后每一块沿用。

## Requirements

### Requirement: 毕业的入口 MUST 移出保留面

一项内建功能的入口一旦改由 pack 声明驱动，其 slug MUST 从 `RESERVED_SURFACES` 移除。保留面按定义不被任何 pack 增删；若 slug 仍在保留面，同 slug 的声明会被合并规则压制，卸载无法撤下入口——「可装可卸」与「保留在保留面」不可兼得。

#### Scenario: 保留面残留会让声明失效

- **WHEN** 一个 slug 同时存在于 `RESERVED_SURFACES` 与某个已装 pack 的 `surfaces` 声明
- **THEN** 合并结果保留保留面条目，该 pack 的声明不生效
- **THEN** 卸载该 pack 后入口仍存在（与「可装可卸」矛盾，属违规状态）

#### Scenario: 毕业即移出

- **WHEN** `memory`、`zhiyu` 的入口迁到 `packs/memory`、`packs/zhiyu`
- **THEN** 二者 MUST 不再出现在 `RESERVED_SURFACES`
- **THEN** 其公开 slug MUST 仍被声明校验接受（加入 `PUBLIC_NAV_SLUGS`），否则合法的声明会被拒

### Requirement: 默认导航由自举安装与工厂预设共同保证

入口移出保留面后，默认部署的导航 MUST 与毕业前逐条一致，且该一致性 MUST 可机检。保证来源是两条，缺一不可：默认部署自举安装声明该入口的 pack；工厂预设显式点名该 slug 并保持其历史位置。本要求 MUST NOT 依赖「保留清单兜底」。

#### Scenario: 有自举安装时逐条一致

- **WHEN** 默认部署完成自举安装（`knowledge`、`memory`、`zhiyu` 三块）
- **THEN** 解析出的 nav 与毕业前的清单在条数与顺序上逐条相等

#### Scenario: 缺自举安装时入口消失且可知

- **WHEN** 某部署阻止了自举安装，或工厂预设漏点了某个毕业 slug
- **THEN** 该入口从 nav 消失（不是「入口在但路由 404」的幽灵态）
- **THEN** 这是一次必须显式登记的行为变更与新失败模式，MUST NOT 被描述为无碍重构

### Requirement: 访客与匿名车道不受声明门影响

在鉴权前渲染的访客/匿名车道 MUST NOT 被入口的 pack 声明门切断。智语的 `/zhiyu/embed/*`、`/zhiyu/join/*` 是嵌入与入会契约，与是否安装智语 pack 无关。

#### Scenario: 未装 pack 时嵌入与入会仍可用

- **WHEN** 智语 pack 未安装（declared 不含 `zhiyu`）
- **THEN** `/zhiyu/embed/*` 与 `/zhiyu/join/*` 仍正常渲染
- **THEN** 只有 `/zhiyu`、`/zhiyu/:roomId` 两条主路由不挂载

#### Scenario: 把声明门套在整个前缀上是违规

- **WHEN** 实现把声明门加在 `/zhiyu/*` 整个前缀上
- **THEN** 未装 pack 时 embed/join 被一并切断，违反本要求
- **THEN** 验收必须含「declared 为空时 embed 仍渲染」的用例

### Requirement: 卸载是显示态契约，且不被重启复活

卸载一个声明入口的 pack MUST 只撤销入口与前端路由挂载，MUST NOT 停止其后端服务或删除数据。用户主动卸载的自举 pack MUST NOT 在下一次启动时被自举安装复活。

#### Scenario: 卸载不动后端与数据

- **WHEN** 卸载 `packs/zhiyu`（或 `packs/memory`）
- **THEN** nav 入口与主路由消失
- **THEN** `gateway/zhiyu/` 后端仍运行、记忆数据仍可经 API 读取（显示态契约）

#### Scenario: 主动卸载不被自举复活

- **WHEN** 用户卸载了一个默认自举的 pack，随后进程重启
- **THEN** 自举安装尊重既有卸载墓碑，不重新安装该 pack

### Requirement: 毕业 slug MUST 绑定唯一所有者

每个从保留面毕业的 slug（`knowledge`、`memory`、`zhiyu`）MUST 在共享数据中恰好绑定一个所有者 packId；该值 MUST 与默认部署自举安装写入 `installed_packs.packId` 的值一致。毕业 slug 的声明 MUST 只接受来自所有者的 pack；来自其他 pack 的同 slug 声明 MUST 被忽略，并留下点名被忽略者与所有者的冲突记录。

#### Scenario: 所有者声明生效、冒名声明被忽略

- **WHEN** 某 pack 声明 `knowledge` 但其 packId 不是 `DECLARED_SLUG_OWNERS.knowledge`
- **THEN** 该声明不进入读面，冲突记录点名该 pack 与真正所有者
- **WHEN** 所有者 pack 同时声明 `knowledge`
- **THEN** nav 中只有一条 `knowledge` 条目，且来自所有者声明

#### Scenario: 所有者卸载后冒名声明不得接管入口

- **WHEN** 所有者 pack 被卸载，仅剩一个非所有者 pack 声明 `knowledge`
- **THEN** `knowledge` 从 nav 消失，主路由不再挂载
- **THEN** 所有者重新安装后入口以所有者声明恢复

### Requirement: 同一 slug 的多条声明 MUST 去重且所有者优先

`declaredSurfaces` MUST 支持可选的 `ownerOf(slug)`（缺省为 `DECLARED_SLUG_OWNERS` 查询），并把所有者声明稳定排序在其他声明之前，使随后「先到先得」的去重等价于「所有者胜出」。`declaredSurfaces` 与 `mergeSurfaces` MUST 都按 `container:slug` 去重；保留面条目 MUST 优先于任何声明，同一 slug 的重复声明 MUST 只保留一条并留下冲突记录。

#### Scenario: 所有者声明晚于其他声明仍胜出

- **WHEN** 两个已装 pack 声明同一 container 的同一 slug，且所有者 pack 在列表中排在后面
- **THEN** 合并结果只含一条该 slug 条目，内容取自所有者声明
- **THEN** 被忽略的声明留下冲突记录

#### Scenario: 保留面不被声明重排

- **WHEN** 某 pack 声明一个仍在保留面的 slug
- **THEN** 合并结果保留保留面条目的位置与内容，声明不生效
