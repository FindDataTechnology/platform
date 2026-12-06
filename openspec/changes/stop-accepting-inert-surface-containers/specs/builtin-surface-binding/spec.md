# Spec Delta: builtin-surface-binding

## MODIFIED Requirements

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
