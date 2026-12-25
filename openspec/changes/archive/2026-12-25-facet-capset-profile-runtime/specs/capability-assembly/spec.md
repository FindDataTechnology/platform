# Spec Delta

## Purpose

Finish the team/role profile story at the execution entry: a role's optional preferences are honored by the assembler as non-required candidates, and `facet work declare --profile <file|id> [--role <id>]` resolves a capability-profile/1 role into its capability-set/1 snapshot (with permissions decided by grants / RBAC) and attaches it to the work card before declare.

## ADDED Requirements

### Requirement: 岗位档案的 optional 偏好由装配器兑现（非必选）

`resolveCapabilitySet` SHALL 接受 `optional[]` 原子 id：每个 id MUST 能在目录解析（未知 → `UNKNOWN_CAPABILITY`）；这些原子是非必选的显式偏好，即使目标词面不命中也可成为候选，选中时 `why` MUST 为 `"optional"`，排序 SHALL 优先于普通命中候选（先显式再按 score/utility/cost/id）；与 `required`/role/dependency 重复时必须选优先。缺权限 MUST 进 `excluded(reason:"permission")`；超预算或超 `maxOptional` MUST 进 `deferred`（budget / max_optional）而不是报错。`resolveCapabilityProfile` MUST 把 `role.optional` 传入装配。

#### Scenario: goal 不命中触发词时 optional 仍以 why=optional 入选
- **WHEN** 岗位 goals 为「做验证」、required 为 demo-pack:beta、optional 为 demo-pack:alpha（其触发词 新需求 不命中目标）执行 profile resolve
- **THEN** 快照与 `context[]` 都含 `[demo-pack:beta, why=required]` 与 `[demo-pack:alpha, why=optional]`

#### Scenario: 显式偏好优先于普通命中
- **WHEN** 目标同时命中普通候选与显式 optional 候选且预算只够一个
- **THEN** 显式 optional 入选（why=optional），普通命中候选进 `deferred(reason:"budget")` 而非消失

#### Scenario: optional 保持非必选：超预算/超上限只 deferred
- **WHEN** 岗位 optional 原子成本超过剩余预算，或 `maxOptional=0`
- **THEN** resolve 成功不抛 `CAPABILITY_BUDGET_EXCEEDED`，该原子分别进 `deferred(reason:"budget")` / `deferred(reason:"max_optional")`

#### Scenario: 缺失权限与未知 id fail-closed
- **WHEN** optional 原子声明权限未授予；或 optional id 不在目录中
- **THEN** 前者进 `excluded(reason:"permission")` 不选中；后者抛 `UNKNOWN_CAPABILITY`

#### Scenario: 与 required 重复时必须选优先
- **WHEN** 同一个原子同时出现在 `required` 与 `optional`（或岗位角色必选）
- **THEN** 快照中该原子 `why` 为 required/role/dependency，而非 optional

### Requirement: work declare 可按岗位能力档案装配快照并声明工作卡

`facet work declare` SHALL 接受 `--profile <file|id> [--role <id>] [--profiles-dir <dir>]`：按路径或 profiles 目录下的裸 id 加载 `capability-profile/1`，解析该岗位能力集快照（与 `facet capability profile resolve` 同参同 digest）并挂到 `card.capabilitySet` 后再声明。单岗位档案可省略 `--role`，多岗位省略 MUST 报 `USAGE`。`--profile` 与 `--goal`/`--require`/`--max-tokens`/`--max-optional` 互斥；卡已带 `capabilitySet` 时 MUST 拒绝且不覆写、不落卡。输出 MUST 含 `profile{file,id,role,requestedPermissions,grantedPermissions}`。

#### Scenario: 真实仓库档案声明与 profile resolve digest 一致并可读回
- **WHEN** 仓库 `capability-profiles/facet-steward.yaml` 经 `facet work declare --card c.json --profile facet-steward --role proposer` 声明
- **THEN** 退出 0，`profile.id=facet-steward`、`profile.role=proposer`，`capabilitySet.digest` 等于 `capability profile resolve --profile capability-profiles/facet-steward.yaml --role proposer` 的 digest，`facet work show` 读回同一 digest 与 role

#### Scenario: 单岗位档案省略 --role 默认该岗位
- **WHEN** 档案只有一个 role 且 declare 给 `--profile <id>` 不给 `--role`
- **THEN** 声明成功，`profile.role` 为该唯一岗位，快照挂到卡上

#### Scenario: 冲突与错误 fail-closed 且不落卡
- **WHEN** 同时给 `--goal` 与 `--profile`；多岗位档案不给 `--role`；`--role` 不在档案；与 `--require/--max-tokens/--max-optional` 混用；卡已带 `capabilitySet`
- **THEN** 均退出 2 且 `error.code="USAGE"`，不覆写快照，`facet work list` 不出现任何失败尝试的卡

#### Scenario: 档案或目录错误码
- **WHEN** `--profile` 指向不存在的档案；或 `--packs-dir` 指向空目录
- **THEN** 前者 `PROFILE_NOT_FOUND`（exit 1），后者 `INVALID_CATALOG`（exit 1），均不落卡

### Requirement: 档案声明权限在声明时经 RBAC/静态授予才通过

岗位档案声明的 `permissions` 在 `work declare --profile` 时 MUST 仍只是申请：授予 SHALL 由显式 `--allow-permission`/`--allow-all-permissions` 与 `lib/rbac-decision.js` 裁决（`--principal` + `--rbac-policies`，action `call`、resource `capability:<permission>`、defaultEffect `deny`、不缓存）决定。未授予或 deny 时必选原子 MUST 抛 `PERMISSION_DENIED`（`details.missing`）；allow 才入选，输出 `permissionDecisions[]`（含 `verdict` 与 `policyId`）；静态授予 MUST 不产生权限决策记录。

#### Scenario: 无授予或 RBAC deny 拒绝声明
- **WHEN** 岗位 required 原子声明权限 `demo.admin`，分别不给授予、给 RBAC deny 策略执行 declare --profile
- **THEN** 两者均退出 1 且 `error.code="PERMISSION_DENIED"`，`details.missing` 为 `["demo.admin"]`，不落卡

#### Scenario: RBAC allow 授予并留下决策记录
- **WHEN** 同一声明加 `--principal agent:demo --rbac-policies <allow.json>`
- **THEN** 声明成功，快照选中该原子，`profile.grantedPermissions` 含 `demo.admin`，`permissionDecisions` 含 verdict=allow 与 policyId

#### Scenario: 静态 --allow-permission 直接授予
- **WHEN** 同一声明改加 `--allow-permission demo.admin`
- **THEN** 声明成功且输出不含权限决策记录（未走 RBAC 裁决）