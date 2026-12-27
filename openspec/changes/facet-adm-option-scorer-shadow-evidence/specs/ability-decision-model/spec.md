# ability-decision-model Specification

## Purpose

ADM（Ability Decision Model）在规则内核默认路径之上以可回退的 sidecar 选项打分器接入：
`FACET_ADM=shadow` 时只记录 proposal 不改变生效快照；`FACET_ADM=enforce` 时仅接受通过
required / 依赖闭包 / 权限 / 预算 / 可选上限硬约束的 proposal，任何异常或违反约束都回退
规则快照并记录 `fallback.reason`。

## ADDED Requirements

### Requirement: shadow 模式只打分不生效，规则快照逐字节不变

在 `FACET_ADM=shadow` 且 ADM sidecar 返回合法 `adm-proposal/1` proposal 时，任意 resolve 调用点
经 `resolveAssembly` / `resolveProfileAssembly` 装配 MUST 返回与 `FACET_ADM=off` 逐字节相同的规则
快照；`adm-decision/1` 记录 MUST 记 `decision.mode="rule"` 且 `admProposal` 非空、`fallback=null`。
sidecar 超时、响应非法或 proposal 违反约束时 MUST 记录对应 `fallback.reason`
（`timeout` / `invalid_proposal` / `constraint_violation`）、返回规则快照且 MUST NOT 阻断 declare。

#### Scenario: shadow 合法 proposal 不改变生效快照且被记录

- **GIVEN** `FACET_ADM=shadow` 且 ADM sidecar 返回合法 proposal
- **WHEN** 5 个 resolve 调用点之一装配（真实 `facet work declare --goal --role` 或
  `facet capability resolve`）
- **THEN** 生效快照仍是规则快照（与 `FACET_ADM=off` 逐字节相同）；decision 记录
  `decision.mode="rule"` 且 `admProposal` 非空；超时 / 非法 / 违反约束时 `fallback.reason`
  被记录且返回规则快照，不阻断 declare

### Requirement: enforce 模式拒绝违反硬约束的 proposal 并回退规则快照

在 `FACET_ADM=enforce` 且 proposal 违反 required / 依赖闭包 / 权限 / 预算 / 可选上限之一时，
装配 MUST 拒绝 proposal、回退规则快照并记 `fallback.reason="constraint_violation"`（含对应
violation code），MUST NOT 返回包含越界原子的快照。

#### Scenario: enforce 违反任一约束即拒绝回退

- **GIVEN** `FACET_ADM=enforce` 且 proposal 违反 required / 依赖闭包 / 权限 / 预算 / 可选上限之一
- **WHEN** 装配
- **THEN** 拒绝 proposal 回退规则快照并记 `fallback.reason="constraint_violation"`，不返回
  越界快照