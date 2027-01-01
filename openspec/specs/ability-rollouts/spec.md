# ability-rollouts Specification

## Purpose
Ability 确定性百分比/cohort 灰度分流：通过持久化 rollout overlay 在不移动通道指针的前提下将部分 cohort 解析到目标版本，并接入解析内核、Store、HTTP、CLI、客户端与 `#/abilities` 可见面。

## Requirements

### Requirement: 确定性 cohort 分桶与解析规则

`packages/facet-kernel/src/ability.js` SHALL 导出 `abilityRolloutBucket({ abilityId, channel, cohortKey })`，使用 FNV-1a 计算 `${abilityId}:${channel}:${cohortKey}` 并取模 100。`resolveAbilityBindings` SHALL 接收 `rolloutsById` 与 `cohortKey`：仅对无显式 range（`*`/latest）的绑定应用 rollout；目标与基线版本均须为 active；`percentage >= 100` 时全部走目标版本；`0 < percentage < 100` 且有 cohortKey 时 bucket < percentage 走目标否则走基线；无 cohortKey 走基线；显式 range 绑定忽略 rollout。

#### Scenario: 50% 灰度稳定分流且缺 cohort 回退基线

- **WHEN** stable 通道基线为 `1.0.0`，rollout overlay 为 `{ version: "1.1.0", baselineVersion: "1.0.0", percentage: 50 }`
- **THEN** bucket 小于 50 的 cohort 解析为 `1.1.0`，其余为 `1.0.0`，缺少 cohortKey 时解析为 `1.0.0`；range 固定 `1.0.0` 的绑定始终解析为 `1.0.0`；目标版本被 deprecated 时忽略 overlay 并回退基线

### Requirement: Store rollout overlay 校验与生命周期联动

`store` SHALL 维护 `ability_rollouts(ability_id, channel, version, baseline_version, percentage, updated_at, updated_by)`，提供 `listRollouts/getRollout/setRollout/clearRollout`。`setRollout` SHALL 校验 percentage 为 0..100 整数、baselineVersion 不得等于目标版本且必须为有效 active 版本，非法抛 400 `ABILITY_ROLLOUT_INVALID`；缺省 baseline 使用通道当前版本（或 stable 版本）。`setChannel` 移动通道指针时 SHALL 删除该通道的 rollout overlay，`resolve`/`resolveMountState`/`previewChannelMove` SHALL 将 rollout 传入内核解析。

#### Scenario: 移动通道清除旧灰度并校验非法比例

- **WHEN** 设置 stable 的 50% rollout 后调用 `setRollout` 传入 `percentage: 101` 或基线等于目标版本，随后 `setChannel` 将 stable 移到目标版本
- **THEN** 非法输入返回 400 `ABILITY_ROLLOUT_INVALID`；移动通道后该 channel 的 rollout 记录被删除，解析全部使用新的 stable 版本

### Requirement: HTTP、CLI、客户端与可见面管理灰度

`GET /api/abilities/:id/rollouts` SHALL 公开只读返回 `{ ok, schema: "ability-rollouts/1", count, rollouts }`；`PUT /api/abilities/:id/channels/:channel/rollout` SHALL 支持 `{ clear: true }` 或 `{ version, percentage, baselineVersion? }` 且写操作走 RBAC `rolloutSet`。`facet ability rollout <abilityId>` SHALL 支持设置/清除/列出。`abilities-client.ts` SHALL 提供对应类型与方法；`#/abilities` SHALL 在通道管理中展示并设置/清除 rollout，文案覆盖五语言 locale。

#### Scenario: 可见面设置并清除灰度

- **WHEN** 管理员在 `#/abilities` 展开 ability 后填写目标版本、基线版本与 25 百分比并点击设置，再点击清除
- **THEN** `GET /api/abilities/:id/rollouts` 先返回一条 25% overlay 记录，清除后返回空列表，且各操作错误通过面板内错误文案反馈
