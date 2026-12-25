# Spec Delta

## Purpose

Teams and job roles stop declaring static isolated skills/MCP lists: a capability-profile/1 document declares, per role, typical goals, required capabilities, permission requests and budget; Facet resolves each role into its own capability-set/1 snapshot and context manifest from the one shared catalog, with permissions granted only by the single RBAC decision point.

## ADDED Requirements

### Requirement: 团队与岗位能力需求档案解析为各岗位能力集快照

Facet SHALL 接受 `capability-profile/1` 文档（`schema`/`id`/`roles[]`，每个岗位含 `goals` 非空、可选 `required`/`optional`/`permissions`/`budget`），并由 `resolveCapabilityProfile` 用统一目录为每个岗位调用 `resolveCapabilitySet` 产出独立的 `capability-set/1` 快照与岗位上下文清单 `context[]`（只含 `id/pack/kind/ref/summary/cost/why` 原子引用，不复制技能文件）。同一资源库原子可被多个岗位同时引用，各岗位快照 `digest` 彼此独立且写进返回的 `digests` 与 `atomsReferenced`（去重排序）。`profile` 级 `budget` 作为岗位默认值，岗位级 `budget` 覆盖之。

#### Scenario: 两个岗位共享同一原子且各自快照 digest 不同
- **WHEN** 仓库 packs 目录 + `capability-profiles/facet-steward.yaml`（proposer 必选 tide-explore/tide-goal，verifier 必选 tide-explore/tide-flow）执行 `facet capability profile resolve`
- **THEN** 两岗位 `snapshot.selected` 都含 `tide-guide:tide-explore`，两快照均通过 `verifyCapabilitySetSnapshot`，digest 不同（proposer != verifier），`atomsReferenced` 去重且含 tide-explore，`context[]` 每项键仅为 `cost/id/kind/pack/ref/summary/why`

#### Scenario: 指定 --role 只解析该岗位且结果与多岗位一致
- **WHEN** 同一档案加 `--role verifier` 再 resolve
- **THEN** `resolved.roleCount=1`，该岗位 snapshot.digest 与不带 `--role` 时 verifier 的 digest 相同

#### Scenario: 岗位级 budget 覆盖 profile 级默认
- **WHEN** profile 级 `budget.maxTokens=4000`，某岗位声明 `budget.maxTokens=600`，其必选原子成本合计 500
- **THEN** 该岗位快照 `budget.maxTokens=600`（而非 4000），另一未覆盖岗位用 4000

### Requirement: 档案禁止静态隔离字段，能力只来自按目标装配

`validateCapabilityProfile` MUST 拒绝在 profile 顶层或 role 级出现静态隔离字段（`skills`、`mcpServers`、`staticSkills`、`staticMcp`、`allowedSkills`、`allowedMcps`），返回 `INVALID_PROFILE` 且错误信息点名字段并含「静态隔离」。档案不得作为静态 skills/MCP 隔离清单的第二来源：岗位可用能力全部来自本次装配快照。

#### Scenario: 顶层静态 skills 清单被拒收
- **WHEN** 一个 profile 含顶层 `skills: [alpha]` 执行 `facet capability profile resolve`
- **THEN** 退出非零，错误码 `INVALID_PROFILE`，`details.errors` 含点名 `skills` 且说明「静态隔离」的条目

#### Scenario: 岗位级静态隔离字段同样被拒收
- **WHEN** 某个 role 含 `mcpServers` 或 `allowedSkills`
- **THEN** `validateCapabilityProfile` 返回 `ok=false`，错误指向该 role 的字段名

### Requirement: 档案声明的权限只是申请，授予走 RBAC 统一裁决点 fail-closed

档案里的 `permissions` MUST 仅作为权限申请，不得自动授予；是否授予由宿主传入 `grants` 或经 `lib/rbac-decision.js` 裁决（`facet capability profile resolve --principal <kind:id> --rbac-policies <file>`：action `call`、resource `capability:<permission>`、defaultEffect `deny`，不缓存）。必选原子缺少任一所需权限 MUST 抛 `PERMISSION_DENIED`（`details.missing` 列出缺失权限）；可选原子缺权限 MUST 进 `excluded`（`reason:"permission"`, `missing[]`）。给出 `--principal` 时每个岗位输出 `permissionDecisions[]`（含 `permission/verdict/policyId`）。

#### Scenario: 无授予时必选原子 PERMISSION_DENIED
- **WHEN** 岗位 `required` 含声明 `permissions:["demo.admin"]` 的能力，但未给 `--allow-permission` 也未给 RBAC allow 策略
- **THEN** 退出非零（exit 1），错误码 `PERMISSION_DENIED`，`details.missing` 为 `["demo.admin"]`

#### Scenario: RBAC deny 拒绝、allow 授予并留痕
- **WHEN** 同一档案加 `--principal agent:demo --rbac-policies <file>`
- **THEN** deny 策略时仍 `PERMISSION_DENIED`；allow 策略时 resolve 成功，`selected` 含该原子，`permissionDecisions` 含该权限 `verdict:"allow"` 与对应 `policyId`

#### Scenario: 静态 --allow-permission 作为显式授予
- **WHEN** 不传 RBAC flags，改传 `--allow-permission demo.admin`
- **THEN** resolve 成功且 selected 含该能力

#### Scenario: 可选原子无权限被排除而非选中
- **WHEN** 岗位未在 `required` 里要求该带权限能力的原子，且未授予其权限
- **THEN** 该原子出现在 `snapshot.excluded`（`reason:"permission"`），不在 `selected`

### Requirement: 档案解析错误结构化且不静默降级

档案缺失、格式非法、`--role` 未声明、packs 目录为空、系统 flags 缺半时，CLI MUST 返回结构化错误并以约定退出码结束（`USAGE` 2；其余 1）：`PROFILE_NOT_FOUND` / `INVALID_PROFILE` / `INVALID_CATALOG` / `USAGE`；`profile list` 对目录里的坏档案 MUST 列进 `skipped` 而不静默丢弃。

#### Scenario: 档案缺失与未声明岗位
- **WHEN** `--profile` 指向不存在的文件，或 `--role ghost` 不在档案 roles 中
- **THEN** 前者 `PROFILE_NOT_FOUND`（exit 1），后者 `USAGE`（exit 2）

#### Scenario: 空 packs 目录与半组 RBAC flags
- **WHEN** `--packs-dir` 指向空目录；或只给 `--principal` 不给 `--rbac-policies`
- **THEN** 前者 `INVALID_CATALOG`（exit 1），后者 `USAGE`（exit 2）

#### Scenario: profile list 列出目录并报告坏档案
- **WHEN** 一个 profiles 目录同时含合法档案与 roles 为空的坏档案，执行 `facet capability profile list --profiles-dir`
- **THEN** `count=1` 列出合法档案 id，`skipped` 含坏档案文件名