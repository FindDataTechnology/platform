# ability-lifecycle-gates Specification

## Purpose
定义版本化 Ability 的版本生命周期（active/deprecated/archived/retired）、解析门禁与挂载刷新保留规则，避免废弃版本被新解析选中且不让常驻会话因软弃用中断。

## Requirements

### Requirement: 非 active 版本不得被新解析选中

`resolveAbilityBindings` SHALL 接受 `lifecycleById`，仅从 `status === "active"` 的版本中解析绑定；当满足语义化版本范围的版本全部不可用时，返回包含 `lifecycle` 与 `replacedBy` 的结构化错误。

#### Scenario: 废弃版本阻断新解析并给出替代版本

- **WHEN** ability 1.0.0 被标记 deprecated 且 `replacedBy` 指向 1.1.0，绑定为 `^1.0.0`
- **THEN** 解析选择 1.1.0；若 1.1.0 不存在则失败并在 errors 中返回 `lifecycle.status=deprecated` 与 `replacedBy`

### Requirement: 只有 deprecated 可在刷新时保留旧挂载

`refreshMount` SHALL 在无活跃匹配时仅对旧快照全部为 deprecated（非 archived/retired）的 mount 保留旧快照并记录事件；archived/retired 必须失败。`setChannel` MUST 拒绝把通道指向非 active 版本。

#### Scenario: 废弃后已有常驻会话保留，归档后阻断

- **WHEN** mount 绑定 `^1.0.0`，1.0.0 被 deprecated 且无其他版本；随后再被 archived
- **THEN** deprecated 时 refresh 返回 `retained: true` 且 digest 不变；archived 后 refresh 抛出 `ABILITY_RESOLVE_FAILED`
