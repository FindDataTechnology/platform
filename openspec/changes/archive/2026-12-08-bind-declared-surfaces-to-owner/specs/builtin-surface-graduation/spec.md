# Spec Delta: builtin-surface-graduation

## ADDED Requirements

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
