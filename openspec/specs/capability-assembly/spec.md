# capability-assembly Specification

## Purpose
Capability assembly (capability-set/1) becomes a runtime mechanism: Facet assembles a capability set from the declared/derived catalog for a goal and attaches it to the work card, and the permissions an atom declares are decided by the single agent-RBAC decision point instead of a hand-maintained allowlist.

## Requirements

### Requirement: 能力声明的权限由 RBAC 统一裁决点裁决

能力原子声明的每个权限名（形如 `<domain>.<action>`，如 `rbac.onboarding`）SHALL 经 `lib/rbac-decision.js` 的 `evaluate()` 裁决：`action` 取 `call`，`resource` 取 `capability:<permission>`，`principal` 与 `policies` 由调用方传入，`defaultEffect` 为 `deny`。只有 `verdict === "allow"` 的权限被授予；裁决结果 SHALL 以 `{ permission, verdict, reason, policyId }` 记录在输出的 `permissionDecisions[]` 中。裁决 MUST NOT 缓存，策略撤销后下一次调用立即生效。

#### Scenario: allow 策略授予权限，能力可进 selected
- **WHEN** 主体 `agent:demo` 持有允许 `capability:rbac.onboarding` 的策略并执行 resolve，能力声明 `permissions:["rbac.onboarding"]`
- **THEN** `permissionDecisions` 含该权限的 `verdict:"allow"` 与对应 `policyId`，该能力可进入 `selected`

#### Scenario: 无策略或 deny 时 fail-closed
- **WHEN** 主体没有该权限的策略，或策略为 deny
- **THEN** 该能力出现在 `excluded`（`reason:"permission"`）而不是 `selected`，`permissionDecisions` 记录其非 allow 裁决

#### Scenario: 撤销策略下一次调用立即生效
- **WHEN** 删除允许 `capability:rbac.onboarding` 的策略后立即再次 resolve
- **THEN** 该能力不再被授予（`excluded`），无需重启或清缓存

### Requirement: work declare 按目标自动装配能力集并挂到卡上

`facet work declare` SHALL 接受 `--goal` 与 `--role/--require/--max-tokens/--max-optional/--allow-permission/--principal/--rbac-policies/--packs-dir`：当卡未携带 `capabilitySet` 且给出 `--goal` 时，CLI MUST 从 packs 目录构建能力目录、调用 `resolveCapabilitySet`，把结果作为 `card.capabilitySet` 再声明任务。卡已携带 `capabilitySet` 与 `--goal` 同时给出时 MUST 报错（不静默覆盖）；都未给出时行为与既有逐字节等价。

#### Scenario: 自动装配声明后卡上带快照且可读回
- **WHEN** 用户对一个未带快照的 run card 执行 `facet work declare --goal "…" --role proposer`
- **THEN** 声明成功，任务 `card.capabilitySet` 的 `selected` 为 tide-explore/tide-goal/tide-flow，`digest` 与同参 `facet capability resolve` 的输出一致，`facet work show` 能读回同一快照

#### Scenario: 同输入重复声明得同一 digest
- **WHEN** 用相同 flags 对两个不同卡 id 执行自动装配
- **THEN** 两张卡上 `capabilitySet.digest` 相同（幂等、可复现）

#### Scenario: 自带快照与 --goal 冲突时报错
- **WHEN** run card 已含 `capabilitySet` 同时传入 `--goal`
- **THEN** 退出非零并说明冲突，卡上的既有快照不被覆盖

### Requirement: 自动装配失败闭锁且不静默降级

自动装配过程中必选能力超预算、必选能力缺权限、目录为空/不可读、packs 目录缺失时，CLI MUST 返回结构化错误（`CAPABILITY_BUDGET_EXCEEDED` / `PERMISSION_DENIED` / `INVALID_CATALOG` 等）并以非零退出，MUST NOT 声明任务或静默丢弃必选能力。

#### Scenario: 必选超预算
- **WHEN** `--require` 的必选能力声明成本合计超过 `--max-tokens`
- **THEN** 返回 `CAPABILITY_BUDGET_EXCEEDED`（含 usedTokens 与 maxTokens），任务未被声明

#### Scenario: 空目录
- **WHEN** `--packs-dir` 指向空目录
- **THEN** 返回 `INVALID_CATALOG`，任务未被声明
