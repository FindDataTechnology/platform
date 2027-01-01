# ability-observability-and-compat Specification

## Purpose
为 Ability 发布增加破坏性变更声明门禁，并提供注册表/通道/挂载/执行等观测统计聚合与运营摘要可见面。

## Requirements

### Requirement: 跨大版本发布必须声明破坏性

`store.publish` SHALL 在已存在更低 major 版本时拒绝发布未声明 `compatibility.breaking === true` 的新 major 版本（`ABILITY_BREAKING_CHANGE_UNDECLARED` 400）；声明后可发布并返回 compatibility。

#### Scenario: 2.0.0 无声明被拒，有声明通过

- **WHEN** 已发布 1.0.0 后发布 2.0.0
- **THEN** 无 `compatibility` 或 `breaking:false` 时 POST /api/abilities 返回 400 与错误码；`{ compatibility: { breaking: true, notes: "..." } }` 时发布成功

### Requirement: 运营统计只读聚合

`GET /api/abilities/stats` SHALL 返回 abilities/versions/channels/mounts/executions/channelEvents/relations 的聚合统计；其中 executions.last30d 只统计 `now` 前 30 天内的执行记录。

#### Scenario: 统计反映挂载与执行

- **WHEN** 发布 ability、记录 mount 与 spawn execution 后请求 `GET /api/abilities/stats`
- **THEN** 返回 200，`stats.mounts.total` 与 `stats.executions.total` 等于实际记录数，`byHarness` 与 `mounts.byAbility` 聚合正确，只读请求不修改数据库
