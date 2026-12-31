# ability-channel-governance Specification

## Purpose
治理 Ability 通道指针与挂载消费方：挂载列表分页/stale 标记、批量 dry-run/执行刷新，以及 stable/canary/custom 通道的可见管理与审计。

## Requirements

### Requirement: 挂载消费方分页与过期识别

`GET /api/abilities/mounts` SHALL 支持按 abilityId/agentId/mode/version 过滤并用 limit/offset 分页，返回 `total/hasMore`；每个 mount SHALL 标明是否落后于当前 stable 版本（`stale` 与 `staleAbilities`）。

#### Scenario: 过滤并识别过期挂载

- **WHEN** ability 1.1.0 成为 stable，而某 mount 仍挂载 1.0.0
- **THEN** 列表过滤该 ability 时返回该 mount 且 `stale === true`，`staleAbilities` 含 `{ id, mountedVersion: "1.0.0", currentStableVersion: "1.1.0" }`

### Requirement: 批量刷新与 dryRun

`POST /api/abilities/mounts/refresh` SHALL 仅允许具备 canPublish 权限的用户调用；`dryRun: true` 不得改写 mount 或追加 mount event，真实执行时逐 mount 返回结果并汇总失败项。

#### Scenario: dryRun 不写库，真实刷新更新挂载摘要

- **WHEN** 调用批量刷新且传入 `dryRun: true`
- **THEN** 响应包含将变更的 mount，但数据库 digest/updatedAt 与事件数不变；去掉 dryRun 后同一 mount 更新到新 digest
