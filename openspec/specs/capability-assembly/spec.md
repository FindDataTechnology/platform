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

### Requirement: 按能力归因装配快照与真实执行结果

`capabilityAttribution({tasks, evidence, ledger, catalog, window})` SHALL 在时间窗内 join 工作卡 `capabilitySet` 快照与结算记录，输出每能力的被选次数、进入执行占比、验收通过率、deferred/excluded 原因分布（含 `missingPermissions`）、声明成本与真实 token 偏差，以及 `totals` 与 `costDeviation` 分布。执行以带 `capabilitySet` 的 evidence 行为准；ledger 只补真实 tokens 或顶无 evidence 的执行，同 task+digest 不双计；真实 tokens 按 selected 数均摊；非法 window 报错。

#### Scenario: 真实 work store 的归因读数
- **WHEN** 5 张带同一 capabilitySet 快照的卡经 work engine 结算（3 张 fail、各自 tokens 400；2 张 unknown、各自 tokens 100），alpha 声明 cost=300，在 `facet capability attribute --root … --space … --packs-dir …` 读取归因
- **THEN** `totals.snapshots=5`、`totals.executions=5`、`totals.evidenceExecutions=5`、`fail=3`、`unknown=2`；alpha `selectedCount=5`、`executedTaskCount=5`、`enteredExecutionRate=1`、`acceptancePassRate=0`、`avgRealTokens=280`、`costDeviationRatio=-0.0667`（aligned）；`costDeviation.aligned>=1`

#### Scenario: 时间窗过滤快照与执行
- **WHEN** 以 `window.since/until` 限定到只覆盖部分快照的区间，或 `--since 2099-01-01T00:00:00Z`
- **THEN** 只有窗内快照计入 `selectedCount`，窗外 evidence 不计入执行；未来窗口得 `snapshots=0`、`executions=0`

#### Scenario: ledger 补真实 tokens 且不双计
- **WHEN** 某 task 的 evidence 行没有 usage，同 task+digest 的 ledger 行带 `tokens{in,out}`；另一 task 只有 ledger 行而带 `capabilitySet`
- **THEN** 前者 tokens 来自 ledger 且执行次数不增加；后者计 1 次执行（该 taskId 无 evidence 时）

#### Scenario: 空输入与非法窗口
- **WHEN** 空 work root 执行 `facet capability attribute`；或 `--since not-a-date`；或 `window.since` 晚于 `window.until`
- **THEN** 前者成功返回全零 totals（`catalogAtoms` 仍为 catalog 原子数）；坏时间 CLI 返回 `USAGE`（exit 2）；内核抛错

### Requirement: 归因结果转成四类对象的带证据修订草稿

`proposeCapabilityRevisions(attribution, {thresholds, generatedAt})` SHALL 按阈值产出针对 `capability-manifest`、`resource`、`team-profile`、`verification-system` 四类对象的修订草稿（动作 revise-capability / recalibrate-cost / rewrite-triggers / request-permission / calibrate-acceptance）。每条草稿 MUST 为 `status:"draft"`、`requiresHumanApproval:true`，附 `reason`、`evidence`、`proposedChange`，MUST NOT 自动应用或写文件；id 形如 `prop:<target>:<capabilityId|global>:<action>`，按 target → capabilityId → action 排序。

#### Scenario: 失败能力产出能力清单草稿
- **WHEN** alpha 被选 5 次、执行 5 次全部 fail（通过率 0 < 0.5）
- **THEN** 产出 `prop:capability-manifest:demo-pack:alpha:revise-capability`，`status:"draft"`、`requiresHumanApproval:true`、`requiresIndependentReview:false`，`evidence.executionCount=5`、`evidence.acceptancePassRate=0`；同时该能力成本偏差仅 -0.0667 在 ±0.5 内，故不产 `recalibrate-cost` 草稿

#### Scenario: 成本长期偏离产出重新标定草稿
- **WHEN** 某能力执行 ≥2 次且声明 cost 与实测均摊偏差 |costDeviationRatio| > 0.5
- **THEN** 产出 `prop:capability-manifest:<id>:recalibrate-cost` 草稿，`evidence.suggestedCost` 等于 avgRealTokens，状态为 draft

#### Scenario: 长期 no_match 与权限排除分别落到资源与团队档案
- **WHEN** 某原子 5 次装配均 deferred(no_match) 且 selectedCount=0；另一原子被 excluded(reason=permission) 达阈值且 missing=["demo.admin"]
- **THEN** 分别产出 `prop:resource:<id>:rewrite-triggers` 与 `prop:team-profile:<id>:request-permission`（`evidence.missingPermissions=["demo.admin"]`），均为 draft

#### Scenario: unknown 占比过高触发验证体系修订草稿
- **WHEN** 5 次结算中 2 次 verdict=unknown（0.4 ≥ 0.34）
- **THEN** 产出 `prop:verification-system:global:calibrate-acceptance`（`capabilityId:null`），`requiresHumanApproval:true` 且 `requiresIndependentReview:true`，`evidence.unknownRate=0.4`

#### Scenario: 阈值可调且非法输入拒收
- **WHEN** 调高 minExecutions/minPassRate 使不足以触发；或传入缺少 capabilities[] 的对象
- **THEN** 前者草稿数严格减少且全为 draft；后者抛 `INVALID_ATTRIBUTION`

### Requirement: 验证体系判据修订须分层独立复核

`verification-system` 型草稿 MUST 标 `requiresIndependentReview:true`：验证判据的修订须与被测对象分层独立复核、经人批准后才生效，MUST NOT 由修订草稿生成方自行批准生效。阈值 MUST 可经 `thresholds` 覆盖，非法 attribution 输入 MUST 抛 `INVALID_ATTRIBUTION`。

#### Scenario: verification-system 草稿需独立复核
- **WHEN** 某 attribution 的 unknown 占比达到阈值生成 verification-system 草稿
- **THEN** 该草稿 `requiresIndependentReview=true`、`requiresHumanApproval=true`、`status="draft"`，且输出中不存在任何已生效状态

#### Scenario: 非法 attribution 输入被拒
- **WHEN** 调用 `proposeCapabilityRevisions({capabilities: "not-an-array"})`
- **THEN** 抛出错误码 `INVALID_ATTRIBUTION`

### Requirement: attribute/propose 用户面与 work 台账同源读账

`facet capability attribute` 与 `facet capability propose` MUST 采用与 `facet work` 相同的 root/space/store 解析读取同一本 work 台账（tasks、evidence、ledger），支持 `--root/--space/--store/--packs-dir/--since/--until/--json`；`propose` 输出带 `generatedAt` ISO 时刻；位置参数非法或坏时间参数 MUST 返回 `USAGE`（exit 2）而非静默忽略。

#### Scenario: attribute 输出结构
- **WHEN** `facet capability attribute --root <dir> --space default --packs-dir <dir> --json`
- **THEN** 输出 `{ok:true, root, space, backend, packsDir, packs, skipped, attribution}`，其中 attribution 为 `capability-attribution/1`

#### Scenario: propose 输出带去重的草稿清单
- **WHEN** 同一 root 执行 `facet capability propose --root <dir> --space default --packs-dir <dir>`
- **THEN** 输出含 `attribution` 与 `proposals{schema:"capability-proposals/1", count, proposals[]}`，`count === proposals.length`，每条带 `generatedAt`

#### Scenario: 多余位置参数报 USAGE
- **WHEN** `facet capability attribute extra --root <dir>`
- **THEN** 退出码 2 且 error.code 为 `USAGE`
