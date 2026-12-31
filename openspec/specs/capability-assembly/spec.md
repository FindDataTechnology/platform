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

### Requirement: 能力闭环归因只经共享 lib/capability-loop.js 读取

`facet capability attribute|propose`、指标 collector、HTTP 读面与巡检 MUST 共用 `lib/capability-loop.js` 的 `readCapabilityLoop`：与 `facet work` 同 root/space/store 解析，读同一 work book 的 tasks/evidence/ledger 与同一 capability catalog，再调同一内核 `capabilityAttribution` / `proposeCapabilityRevisions`。CLI 输出字段 MUST 保持 `ok/root/space/backend/packsDir/packs/skipped/attribution`（`attribute`）与追加 `proposals`（`propose`）不变。

#### Scenario: CLI 改调共享库后输出不回退
- **WHEN** 按旧方式运行 `facet capability attribute` 与 `propose`（含 `--root/--space/--packs-dir/--since/--until`）
- **THEN** 归因 totals、能力条目与草稿 id 与旧实现一致；`test/capability-verify-loop.test.mjs` 全绿；空 work root 仍返回零 totals 而非报错

#### Scenario: 共享读取透传窗口并产出草稿
- **WHEN** 以注入 store 的 work book（3 张同快照失败卡 + alpha/idle 目录）调用 `readCapabilityLoop({since,until})`
- **THEN** 返回 `schema="capability-loop/1"`、窗口内 `totals.snapshots=3`、`proposals.count=2`，每条草稿 `status="draft"` 且 `requiresHumanApproval=true`，`generatedAt` 透传

### Requirement: capability-loop 指标 collector 与本体登记

`builtinRegistry` MUST 注册 `capability-loop` collector（layer `L4-outcome`），发出 6 个 `capability.*` 指标并在 `lib/facet-metric-ontology.js` 声明实体 `capability_loop`、6 条 wired 指标与 `measures` 关系（ontologyCoverage 无 missing/stale）。`capability.acceptance_pass_rate` 在 `executions=0` 时 MUST 为 `null`（不写 0）；读取 work book 失败时 collector MUST 为 `status="error"` 且不发出任何指标。

#### Scenario: 六指标与本体一致
- **WHEN** collector 读到 snapshots=5、executions=4、pass=3、成本偏离 1 高估+1 低估、权限排除 2、草稿 3
- **THEN** 发出的 6 个指标值为 `5/4/0.75/2/2/3`，unit 与 direction 与本体声明一致，`ontologyCoverage` missing 为空

#### Scenario: 无执行与读失败都不造假 0
- **WHEN** 归因 executions=0；或 collector 的 reader 抛错
- **THEN** 前者 `capability.acceptance_pass_rate=null`；后者 collector `status="error"`、`metrics={}`、`flattenMetrics` 无该 collector 键

### Requirement: GET /api/capability/loop 只读读面

facet 服务 MUST 提供 `GET /api/capability/loop?days=N`（`days` 钳制到 1..90，非数字回落 7），用 `resolveUser` 鉴权（匿名 401）、带 CORS 读头与 `Cache-Control: no-store`。可读时返回 200 `{ok:true,schema:"capability-loop-api/1",days,since,until,attribution,proposals,...}`；读不到 work book 时 MUST 返回 503 `{ok:false,error:"capability_loop_unreadable",detail}` 且不携带 attribution/proposals。

#### Scenario: 匿名请求 401 且不读库
- **WHEN** `resolveUser` 返回 null 请求该路由
- **THEN** 返回 401 并含 loginUrl，注入的 readLoop 未被调用

#### Scenario: 可读 200 与 days 钳制
- **WHEN** 已登录请求 `days=30`（或 `days=999`、`days=abc`、缺省）
- **THEN** 200 展平载荷含 attribution/proposals/packs 且 `days` 分别为 30/90/7/7，`since=until-days*24h`，`until` 由注入 now 给出

#### Scenario: 读不到 work book 返回 503
- **WHEN** readLoop 抛错
- **THEN** 503 `ok=false`、`error="capability_loop_unreadable"`、detail 含原始错误信息，响应无 attribution/proposals 键

### Requirement: 观测看板能力装配自迭代闭环面板

`facet/web/public/observability.html` MUST 含「能力装配自迭代闭环（L4）」面板：fetch `api/capability/loop?days=7`，渲染 6 张 KPI 卡、能力归因明细表与修订草稿列表（标注「人批 + 独立复核」），并入 `refreshAll()` 与 60s 定时刷新；失败 MUST 在 `#caperr` 显示错误；内联脚本 MUST 可编译。

#### Scenario: 面板元素与刷新接线齐全
- **WHEN** 读取 `observability.html`
- **THEN** 包含 `#cap-snaps/#cap-execs/#cap-drafts/#capCards/#capTable/#capProposals/#caperr`、`fetch("api/capability/loop?days=7", { cache: "no-store" })`、`refreshCapability` 并入 `refreshAll`、`setInterval(refreshCapability, 60000)`，内联 `<script>` 用 `new Function` 编译不抛错

#### Scenario: 读取失败走错误提示而非静默
- **WHEN** `/api/capability/loop` 返回 `ok:false`
- **THEN** 前端 `throw` 并在 `#caperr` 渲染「读取 /api/capability/loop 失败：…」

### Requirement: drive 巡检接入 capability-loop 草稿告警

`scripts/tide-drive.mjs` 每拍 MUST best-effort 调用 `capabilityLoopPatrol`（默认 `readCapabilityLoop` 近 7 天窗口）；有草稿时打印具名行并落 `wave_events(kind="drive.capability_loop_alarm")`，草稿 id 集合不变 MUST 静默、变化 MUST 再 emit 一次，`capabilityLoopEventSql` MUST 原子去重（sqlite `IS NOT` / PG `IS DISTINCT FROM ...::jsonb`）；无草稿或 dryRun MUST 不 emit；巡检抛错 MUST 只 warn 不中断本拍派发。

#### Scenario: 首拍告警、同集合静默、集合变化再告警
- **WHEN** 注入 work 读数含两份草稿，首拍无历史告警行
- **THEN** `action="print-and-emit"`、`emit` 一次且 detail 只含草稿身份（无时间、无 generatedAt）；下一拍历史行 detail 相同 → `action="silent"` 不 emit；新增一份草稿 → 再次 emit

#### Scenario: clean 与 dryRun 都不落告警行
- **WHEN** 归因无草稿；或 `dryRun=true`
- **THEN** 前者 `action="silent"`；后者 `action="print-only"`，两者 `emit` 均未被调用

#### Scenario: main 接线与失败只 warn
- **WHEN** 检查 `scripts/tide-drive.mjs` 源码与 event SQL
- **THEN** 存在 `capabilityLoopPatrol({ dryRun, ... })` best-effort try 块与 `capability-loop patrol failed (best-effort)` warn；sqlite SQL 含 `IS NOT '…'`、PG SQL 含 `IS DISTINCT FROM '…'::jsonb`

### Requirement: 能力修订账本与草稿状态叠加

`lib/capability-revisions.js` MUST 以 `capability-revisions/1` 账本记录草稿生命周期（`draft → approved → applied` 或 `draft|approved → rejected`），落 `<root>/capability-revisions.json`（`FACET_CAPABILITY_REVISIONS_FILE` 覆盖），原子写并审计 `approval / independentReview / rejection / application` 与草稿快照。`readCapabilityLoop` MUST 把账本决定叠加到草稿输出并附 `revisions{file,updatedAt,counts,records,calibrations}`；损坏账本 MUST 抛 `INVALID_REVISION_LEDGER`。草稿生成本身 MUST 继续不写任何文件。

#### Scenario: 账本叠加到闭环读面
- **WHEN** 账本中某草稿记为 approved/application，调用 `readCapabilityLoop`
- **THEN** 对应草稿 `status="approved"` 且带 `approval.by` 等字段，`revisions.counts` 计数正确、`records` 含摘要；无账本时草稿仍为 `status="draft"`

#### Scenario: 损坏账本不静默
- **WHEN** `<root>/capability-revisions.json` 非法 JSON 或 schema 不匹配
- **THEN** `readRevisionLedger` 抛 `error.code="INVALID_REVISION_LEDGER"`

### Requirement: 草稿批准/拒绝与验证体系独立复核门

`approveCapabilityRevision` MUST 要求非空 `by`，仅允许 `draft → approved`；`requiresIndependentReview` 的验证体系草稿 MUST 要求非空 `reviewBy` 且 `reviewBy !== by`（否则 `INDEPENDENT_REVIEW_REQUIRED` / `REVIEWER_MUST_DIFFER_FROM_APPROVER`）。`rejectCapabilityRevision` MUST 仅允许 `draft|approved → rejected`；`applied/rejected` 为终态，重复决定 MUST 抛 `REVISION_STATE_INVALID`。`applyCapabilityRevision` MUST 要求已有 approved 记录（否则 `REVISION_NOT_APPROVED`）。

#### Scenario: 验证体系草稿须他人复核
- **WHEN** 对 verification-system 草稿以 `by=alice` 批准但不给 `reviewBy`、或 `reviewBy=alice`
- **THEN** 分别抛 `INDEPENDENT_REVIEW_REQUIRED`、`REVIEWER_MUST_DIFFER_FROM_APPROVER`；改 `reviewBy=bob` 后 `status="approved"` 且 `independentReview.by="bob"`

#### Scenario: 状态机与终态
- **WHEN** 对已 applied 或 rejected 的草稿再次 approve/reject/apply，或对未批准草稿 apply
- **THEN** 前两者抛 `REVISION_STATE_INVALID`，后者抛 `REVISION_NOT_APPROVED`

### Requirement: 批准后的结构化应用

`applyCapabilityRevision` MUST 仅在已有 approved 记录时应用并写账本：`recalibrate-cost` 按 `evidence.suggestedCost` 四舍五入取正整数改 `packs/<pack>/manifest.json` 的 `capabilities[].cost`；`revise-capability`/`rewrite-triggers` 须 `patch`（triggers/summary/requires/cost，经 `validateCapabilityDeclarations` 校验）否则 `PATCH_REQUIRED`。

#### Scenario: recalibrate-cost 自动落 manifest
- **WHEN** 批准并 apply `demo-pack:alpha` 的 recalibrate-cost 草稿（`suggestedCost=420.4`）
- **THEN** manifest `capabilities[alpha].cost` 由 100 变为 420，`application.changes[0]` 记录 field/before/after；重复 apply 抛 `REVISION_STATE_INVALID`

#### Scenario: revise/rewrite 补丁校验
- **WHEN** revise-capability 无 patch、patch 含非法键、triggers 为空数组或能力不存在
- **THEN** 分别抛 `PATCH_REQUIRED` / `PATCH_INVALID` / `PATCH_INVALID` / `CAPABILITY_NOT_FOUND`；给合法 patch 后 manifest 字段更新

### Requirement: 团队档案与验证体系修订的应用

`request-permission` MUST 把 `evidence.missingPermissions` 追加到引用该能力的 capability-profile role.permissions（保留 YAML 注释、写后重校验；多 role 命中须 `patch.profileFile+role`，否则 `PROFILE_TARGET_AMBIGUOUS`）。`verification-system` MUST 要求已记录独立复核且 `patch.acceptanceGuide` 非空（否则 `INDEPENDENT_REVIEW_REQUIRED` / `PATCH_REQUIRED`），校准写入账本 `application.calibration`。

#### Scenario: 档案权限追加与歧义消解
- **WHEN** request-permission 草稿指向被单一 role 引用的能力；或同一能力被两个 profile role 引用
- **THEN** 前者权限追加到该 role 且 YAML 注释保留；后者无 patch 抛 `PROFILE_TARGET_AMBIGUOUS`，给 `profileFile+role` 后只改指定 role

#### Scenario: 验证体系校准须独立复核
- **WHEN** 对已有独立复核记录的 verification-system 草稿 apply 但缺 `acceptanceGuide`；或伪造的无独立复核 approved 记录 apply
- **THEN** 前者抛 `PATCH_REQUIRED`，给 `acceptanceGuide` 后 `application.calibration` 记录文本与 appliedBy；后者抛 `INDEPENDENT_REVIEW_REQUIRED`

### Requirement: 显式 autoapply 策略仅限结构化动作

`autoApplyRevisions` MUST 要求非空 `allow` 且仅接受 `recalibrate-cost` / `request-permission`（否则 `INVALID_AUTO_APPLY_ALLOWLIST`）；MUST 永不自动批准/应用 `verification-system` 或 `requiresIndependentReview` 草稿；`dryRun=true` MUST 只返回 `planned` 不写账本/文件；每个自动决策 MUST 记录 `method="auto-policy"` 与 actor `by`；单条失败 MUST 进 `failures` 不影响其余草稿。

#### Scenario: 白名单与跳过
- **WHEN** `allow=["recalibrate-cost","request-permission"]` 扫描含 cost/profile/verify/revise 草稿的 loop
- **THEN** cost/profile 变 applied（approval/application 的 method 均为 `auto-policy`），verify 进 skipped（`requires-independent-review`），revise 进 skipped（`not-allowlisted`）；`dryRun` 下无账本文件且 manifest 未改

#### Scenario: 非法白名单
- **WHEN** `allow` 为空或包含 `calibrate-acceptance`
- **THEN** 抛 `error.code="INVALID_AUTO_APPLY_ALLOWLIST"`

### Requirement: 修订决策 HTTP 写接口与看板交互式审批

`facet/capability-routes.js` MUST 注册 `POST /api/capability/revisions/{approve,reject,apply,autoapply}`：匿名 401 且不读账本，actor 取自认证用户（不信任 body.by），受全局 rbacMiddleware 写闸，错误结构化 400/404/409/503；`GET /api/capability/loop` MUST 追加 `revisions`。`observability.html` MUST 提供 approve/reject/apply 按钮（`capDecision`）与 `#caperr` 错误提示。巡检 MUST 只对 draft/approved 告警，`capability.proposals_draft` MUST 只数 effective draft。

#### Scenario: HTTP 审批闭环与错误码
- **WHEN** 匿名 POST 任一写路由；或已认证 approve verification 草稿缺 reviewBy；或 approve 后 apply cost 草稿
- **THEN** 匿名 401 且 readLoop 未调用；缺复核人 409 `INDEPENDENT_REVIEW_REQUIRED`；cost apply 200 且 manifest 成本更新、账本记录 actor 为认证用户

#### Scenario: 看板按钮与巡检过滤
- **WHEN** 静态检查 `observability.html` 与跑 `capabilityLoopRound` / collector 测试
- **THEN** 页面含 `capDecision`、三个按钮 onclick、`api/capability/revisions/` fetch、独立复核/补丁/acceptanceGuide prompt 与「已应用的验证体系校准」，内联脚本可编译；applied/rejected 草稿不告警；`capability.proposals_draft` 只计 draft

### Requirement: 手机派单真实入口自动装配能力集

`POST /api/facet/mobile/work` SHALL 在声明 run card 之前自动装配 `capability-set/1` 快照并挂到 `card.capabilitySet`：`goal` 缺省为 `prompt`，可选 `role` 与 `profile`（多角色档案未给 `role` 报 `PROFILE_ROLE_REQUIRED`）。装配权限 MUST fail-closed；目录缺失/为空或档案/装配失败 MUST 在 `engine.declare` 前返回结构化 400，不静默声明未装配的卡。响应与任务读面 SHALL 暴露能力集摘要与 `verificationCalibrations[]`，结算记录 MUST 带快照摘要与 selected。

#### Scenario: 手机派单自动带快照并可在结算记录追溯
- **WHEN** 已认证用户向在线节点承载的项目 POST `/api/facet/mobile/work` `{project,prompt:"请修复组件 widget",role:"builder"}`
- **THEN** 返回 201，响应与存储卡都带 `capabilitySet`（digest 一致、selected 含匹配能力、缺权限能力计入 excludedCount）；节点 tick 结算后 evidence 与 ledger 的 `capabilitySet` 含同一 digest 与 selected

#### Scenario: profile 按 id + role 装配，多角色缺 role 结构化拒绝
- **WHEN** POST 带 `profile:"demo", role:"builder"`，以及同 profile 不带 role
- **THEN** 前者 201 且 selected 由 profile 的 required 装配并回传 `profile{id:"demo",role:"builder"}`；后者 400 `PROFILE_ROLE_REQUIRED`

#### Scenario: 目录缺失或非法在声明前失败闭锁
- **WHEN** packs 目录不存在/为空时 POST 派单
- **THEN** 返回 400 `INVALID_CATALOG`，store 中任务数不增加（未声明任务）

### Requirement: 验证体系校准被新声明卡消费并随结算留痕

宿主 SHALL 提供 `activeVerificationCalibrations` 从 capability-revisions/1 账本读取已 applied 的 verification-system 校准，并在 `facet work declare` 与手机派单声明前应用到卡：`card.verificationCalibrations` 记录 `{revisionId,acceptanceGuide,...}`；每个 `kind:"llm-judged"` 验收项的 `rubric` MUST 追加一次 `[验收校准 <revisionId>] <acceptanceGuide>` 块（按 revisionId 幂等），其他验收项 MUST 保持原样；无账本或无校准时卡 MUST 逐字节不变。work 内核 MUST 校验 `verificationCalibrations` 形状（非空数组、每项非空 acceptanceGuide），并在结算时把校准标识与指南写入 evidence 与 ledger。

#### Scenario: 已应用校准追加到 llm-judged rubric 且不改确定性断言
- **WHEN** 账本存在已应用 verification-system 校准，用户用 `facet work declare` 声明含 `command-succeeds` 与 `llm-judged` 两项验收的卡
- **THEN** 卡上 `verificationCalibrations[0].revisionId` 为该修订；`llm-judged.rubric` 含原始标准与 `[验收校准 <id>] <guide>` 块（重复应用不重复追加）；`command-succeeds` 项不变

#### Scenario: 校准随结算写入 evidence/ledger
- **WHEN** 带 `verificationCalibrations` 的卡被 tick 结算
- **THEN** evidence 与 ledger 记录都含 `verificationCalibrations.calibrations[]`（revisionId 与 acceptanceGuide）；非法形状的卡在 declare 时抛 `INVALID_CARD`

### Requirement: 定时自迭代 tick 按策略节流并只自动应用白名单草稿

宿主 SHALL 提供 `runCapabilityLoopTick`：策略 `<root>/capability-loop-policy.json` 缺省或 `enabled:false` 时 MUST 返回 `action:"disabled"` 且不读 work book；非法策略 MUST 抛 `INVALID_LOOP_POLICY`。启用且到 `minIntervalMs` 节流点时 SHALL 读取 7 天闭环并调用 `autoApplyRevisions`，只自动处理 allowlist 子集；验证体系/需独立复核草稿 MUST 跳过；`dry-run` MUST NOT 改任何文件；自动决策 MUST 以 `method:"auto-policy"` 与策略 actor 审计。

#### Scenario: 策略停用不读库，启用后按节流自动应用白名单草稿
- **WHEN** 无策略文件执行 tick，以及写入 `enabled:true, allow:["recalibrate-cost"], by:"tide-drive"` 后连续两次调用（间隔小于与大于 minIntervalMs）
- **THEN** 首次 `action:"disabled"` 且 read 调用次数为 0；启用后首次 `action:"applied"`，recalibrate-cost 草稿落 manifest、账本 approval/application 的 method 为 `auto-policy`、actor 为 `tide-drive`，verification-system 草稿留在 draft 且 skipped 原因 `requires-independent-review`；未到间隔的调用 `action:"throttled"` 且不读库、不写新状态；状态文件记录 lastRunAt

#### Scenario: 非法策略失败闭锁
- **WHEN** 策略文件 JSON 损坏、schema 不符、allow 含非白名单动作或 enabled 但 allow 为空
- **THEN** tick 拒绝执行并抛 `INVALID_LOOP_POLICY`

### Requirement: 自迭代 tick 的 CLI 与巡检接线

CLI SHALL 提供 `facet capability tick`（支持 `--allow/--by/--dry-run/--min-interval/--policy-file/--state-file` 与工作簿选项，显式 `--allow` 一次性覆盖策略 allowlist）；`tide-drive` 巡检拍 SHALL best-effort 调用 `runCapabilityLoopTick`，失败只 warn 不中断本拍。

#### Scenario: CLI dry-run 与巡检查线
- **WHEN** 执行 `facet capability tick --allow recalibrate-cost --by cli-smoke --dry-run`，并检查 `scripts/tide-drive.mjs`
- **THEN** CLI 返回 0 并输出 `action:"dry-run"`、`policy.allow`/`policy.by` 覆盖值与 `autoApply.dryRun:true`，不写状态文件；`tide-drive` 源码含 `runCapabilityLoopTick` best-effort 调用、自迭代结果打印与只 warn 的失败路径

### Requirement: 执行面聚焦上下文只含选中能力

宿主 SHALL 提供 `buildCapabilityContext`，读取 `capability-set/1` 快照并产出聚焦 system prompt：含 digest、目标、可选岗位、已装配能力清单与“只使用本次装配能力、不要假装调用未提供工具”的约束。prompt 仅内联选中 `kind:"skill"` 的正文，未选中能力正文 MUST NOT 出现；选中 `kind:"mcp"` SHALL 列清单并注明工具未提供时不要假装调用；缺失或非法快照 MUST 返回 null。

#### Scenario: 选中技能正文注入，未选中正文不出现
- **WHEN** 一个 capability-set/1 快照只选中 `demo-pack:alpha`，packs 中同时存在 alpha 与 beta 的 SKILL.md
- **THEN** `systemPrompt` 含 digest、目标、`demo-pack:alpha` 与 alpha 正文标记（frontmatter 已去除），不含 beta 正文标记或 `demo-pack:beta`；`mounted.skills` 仅一条且 `injected:true`、`truncated:false`

### Requirement: 上下文内联、预算与降级

packs 目录解析顺序 MUST 为显式参数 > `FACET_PACKS_DIR` > `<cwd>/packs` > 仓库相对 `packs`；技能正文 SHALL 从 `packs/<pack>/skills/<ref>/SKILL.md` 或 manifest `skills[].content` 读取并去 frontmatter，pack/ref 段 MUST 拒绝路径穿越。技能正文总预算 SHALL 默认 32,000 字；缺 packs、正文不存在或超预算 MUST 以明确占位说明降级而不抛错。`mounted` 摘要 MUST 只含元数据（digest/selected/注入状态/缺失/截断/MCP/字数），不含正文。

#### Scenario: 缺失 packs、超预算与 MCP 的诚实降级
- **WHEN** packs 目录不存在、技能正文超过 `budgetChars`、或快照仅选中 MCP 能力
- **THEN** 缺 packs 时 prompt 仍列已选能力并注明正文不可得、`mounted.missingSkills` 记录原因；超预算时 `mounted.usedChars <= budgetChars` 且标记截断/预算耗尽；MCP 能力进入 `mounted.mcp` 且 prompt 含“不要假装调用”说明

### Requirement: 工作会话按 harness 通道注入上下文

`openWorkHarnessSession` SHALL 在 `openAcpSession` 之前按 `task.card.capabilitySet` 构建上下文并传 `systemPrompt`：`claude`/`acp` 走 ACP systemPrompt meta；忽略该 meta 的 harness（如 `doubao`）MUST 由宿主返回同文 `promptPrefix`。无 `capabilitySet` 或 `FACET_WORK_CAPSET_CONTEXT=0` 时 MUST 不注入，ACP 入参保持旧形状。

#### Scenario: doubao 与 claude 通道差异及关闭开关
- **WHEN** 带 proposer 快照的工作卡分别在 `doubao` 与 `claude` 下打开会话，以及无快照或 `FACET_WORK_CAPSET_CONTEXT=0` 时打开会话
- **THEN** doubao 与 claude 的 `systemPrompt` 都含 digest、已选 3 条 guide 与执行约束，`capabilityContext.skills` 3 条均 `injected:true`；doubao 返回同文 `promptPrefix`，claude 不返回；无快照或开关关闭时入参无 `systemPrompt`、返回无 `promptPrefix`/`capabilityContext`

### Requirement: 执行器应用 promptPrefix 并留痕能力上下文摘要

`createSessionHarnessExecutor` SHALL 在 `openSession` 返回 `promptPrefix` 时把 `turn` 的用户 prompt 设为 `<promptPrefix>\n\n---\n\n<prompt>`，并把紧凑 `capabilityContext` 摘要写入 evidence 的 `evidence.capabilityContext` 与 `facts.capabilityContext`。没有 `promptPrefix` 或 `capabilityContext` 时 records MUST 保持旧形状。

#### Scenario: 执行器拼接 promptPrefix 并把挂载摘要写入 evidence
- **WHEN** `openSession` 返回带 `promptPrefix` 与 `capabilityContext` 的会话包装，且卡经 work engine tick 结算
- **THEN** `session.turn` 收到 `<promptPrefix>\n\n---\n\n<prompt>`；evidence 记录的 `evidence.capabilityContext` 与 `facts.capabilityContext` 均含同一摘要（digest/selected/skills/mcp/usedChars 等）；legacy 无这些字段时记录不含 `capabilityContext`

### Requirement: 能力修订应用落持久快照并在运行树漂移后对账

`applyCapabilityRevision` SHALL 在成功修改运行文件后把每个改动文件（`packs/<pack>/manifest.json`、`capability-profiles/*.yaml`）的完整内容、sha256 与修订 ID 快照到 `<root>/capability-applied/`（`FACET_CAPABILITY_APPLIED_DIR` 可覆盖），并在账本 `application.durable` 记录 storeDir 与 recorded 文件键。提供 `reconcileAppliedFiles` 按索引与快照哈希校验，把被覆盖或缺失的运行文件原子回写，dry-run MUST 只报告 `would-restore` 不写盘；快照文件哈希不匹配时 MUST 记 `corruptSnapshots` 且不写入运行树。可选 `FACET_CAPSET_SOURCE_ROOT` SHALL 仅镜像到已存在的源检出目标文件，缺失时记录 `source-target-missing` 跳过。

#### Scenario: 自动应用后运行树被旧文件覆盖，snapshot 与 reconcile 恢复
- **WHEN** `autoapply` 将 manifest 的 `cost` 从 100 改为 500，随后运行树被同步覆盖回 cost 100，再执行 `reconcileAppliedFiles`
- **THEN** 持久 store 的 `index.json` 记录该文件的 sha256 与修订 ID；dry-run 返回 1 条 `would-restore` 且运行树仍为 100；非 dry-run 原子恢复为 500，第二次 reconcile 返回 `upToDate` 且不再改写

#### Scenario: 持久快照与可选源检出镜像
- **WHEN** `autoapply` 同时应用 manifest 与团队档案修订，并设置 `FACET_CAPSET_SOURCE_ROOT` 指向存在目标文件的源检出
- **THEN** 账本 `application.durable.recorded` 分别包含 `packs/.../manifest.json` 与 `profiles/...yaml`，源检出的两份目标文件同步为已应用内容，目标文件不存在时记录 `source-target-missing` 不创建新文件

### Requirement: 定时 tick 先对账再执行，CLI reconcile 可预演与恢复

`runCapabilityLoopTick` SHALL 在策略判断/autoapply 之前及读取 loop 后执行 `reconcileAppliedFiles`；运行树因漂移被恢复后 MUST 重读 loop 再继续；任何 tick（含 disabled、throttled、dry-run）只要持久 store 有条目就 MUST 进行对账并在结果中返回 `reconcile`；恢复数量写入状态文件 `reconciled`。CLI SHALL 提供 `facet capability reconcile [--dry-run] [--packs-dir] [--profiles-dir] [--root]` 输出结构化对账结果。

#### Scenario: tick 自动恢复被同步覆盖的已应用修订
- **WHEN** 一次到期 tick 自动应用了 cost 修订，之后运行树被覆盖回旧 manifest，到下一个 tick 间隔
- **THEN** 第二次 tick 的 `reconcile.restored` 包含 `packs/demo-pack/manifest.json`，运行树文件恢复为 cost 500，随后重新读取 loop 并跳过已 applied 的草稿，状态文件 `reconciled=1`

#### Scenario: CLI reconcile 预演不写盘、实跑恢复漂移
- **WHEN** 通过真实 `facet capability reconcile` CLI 进程先 `--dry-run` 再正式执行
- **THEN** dry-run 输出 `dryRun:true`、`restored[0].action="would-restore"` 且文件保持旧值；正式执行输出 `restored[0].action="overwritten"` 并把文件恢复为持久快照内容

### Requirement: 工作会话按真实端点解析选中的 MCP 能力

`buildWorkMcpPlan` SHALL 从 `capability-set/1` 选中项提取 `kind:"mcp"` 能力，按 pack manifest `resolvedEndpoint` → 操作员 `MCP_CONFIG_PATH`/`<cwd>/mcp.json`（`{url,headers?}` 或绝对路径 `{command,args?,env?}`）→ 本地市场目录快照 `market-catalog.json` 的 `configTemplate.url` 顺序解析端点（`FACET_MCP_CATALOG_FILE` 可覆盖）。模板占位 Authorization MUST NOT 原样复制；已存 `wgk-` 键只附在 wire headers，summary/prompt/evidence MUST NOT 含密钥或 Authorization 头；无端点/非法 URL/相对命令 MUST 记 `skipped` 不伪造行。

#### Scenario: 真实 pack 与市场目录解析 fd-memory/fd-knowledge，library 诚实跳过
- **WHEN** 快照选中 `facet-steward-team:mcp.fd-memory`、`knowledge:mcp.fd-knowledge`、`facet-steward-team:mcp.library`，使用真实 packs 与 tracked `market-catalog.json`
- **THEN** claude 计划 `mode="http"`，fd-memory 与 fd-knowledge 解析为 `market-catalog` 来源的真实 URL 行并带 `Bearer wgk-…`，无 `<your_token>` 占位；library 进 `skipped`（`no-endpoint`）；doubao 计划把这两条真实端点映射为绝对路径 node + `http-mcp-stdio-bridge.mjs` 的 stdio 行

### Requirement: 工作会话把 MCP 行传入 ACP 并如实留痕

解析结果 MUST 经共享 `mcpRowsForHarness` 映射（claude/acp/codex 用 http；doubao 经本地 stdio 桥）。`openWorkHarnessSession` SHALL 把 resolved 行作为 `mcpServers` 传给 `openAcpSession`，并把接线状态写入 prompt「MCP 接线状态」与 `capabilityContext.mcpWiring`（含 evidence/facts）。未知 harness 或桥缺失 MUST 返回 `mode:"unavailable"`、`rows:[]` 且把 resolved 项移入 `skipped`。

#### Scenario: 工作会话把 mcpServers 传入 openAcpSession 并留痕
- **WHEN** 带选中 MCP 能力的工作卡经 `openWorkHarnessSession` 打开 claude 会话并进入 work engine 结算
- **THEN** `openAcpSession` 收到含真实 url 与 Authorization 头的 `mcpServers` 行；prompt 含「MCP 接线状态（本次 ACP 会话）」与已接入来源；`capabilityContext.mcpWiring` 写入 evidence 与 facts，prompt/evidence 均不含密钥

#### Scenario: 未知 harness 或缺桥诚实 unavailable
- **WHEN** 同一选中 MCP 能力在未知 harness 下构建计划，或 doubao 的桥探测返回 unavailable
- **THEN** 计划 `mode="unavailable"`、`rows=[]`、`resolved=[]`，对应项进入 `skipped` 且原因为 `unknown-harness` 或 `no-bridge-command`，prompt 写明「已接入：（无）」

### Requirement: 验收校准进入执行面聚焦上下文

`buildCapabilityContext` SHALL 接收 `verificationCalibrations`，把非空 `acceptanceGuide` 以「验收校准（验证体系已应用）」段落内联进聚焦 systemPrompt，并在 `mounted.calibrations` 记录 revisionId 与 guide；`openWorkHarnessSession` MUST 从 `task.card.verificationCalibrations` 传入，`doubao` 等经 `promptPrefix` 收到同一校准文本。无校准或非法条目时 MUST 不出现该校准段。

#### Scenario: 手机 command-succeeds 卡带校准后 prompt 实际消费且仍能结算
- **WHEN** 一张带 capability-set/1 快照、`acceptance:[{id:"normal-end",kind:"command-succeeds"}]` 与 `verificationCalibrations` 的手机式工作卡在 doubao 通道打开会话并 tick 结算
- **THEN** `systemPrompt` 与 `promptPrefix` 含 `[验收校准 <revisionId>] <acceptanceGuide>` 与「确定性验收项仍照常执行」；`capabilityContext.calibrations` 写入 evidence/facts，内核 `verificationCalibrations` 留痕照旧；确定性验收仍通过并 `committed`（无需 llm-judged kind）

### Requirement: 工作卡携带的能力集快照在声明时校验并固化

work 内核 SHALL 在 `validateRunCard` 中校验 `card.capabilitySet`（字段存在时）：
`verifyCapabilitySetSnapshot` MUST 同时通过 `capability-set/1` schema 与内容 digest 校验；
不合法快照 MUST 以 `INVALID_CARD` 拒绝声明（信息含 `digest does not match` 或 schema 错误）
且 MUST NOT 落任务记录。合法快照 SHALL 随卡原样固化，`facet work declare` 后任务进入
`pending`，`facet work show` 读回同一 digest 与 selected ids。

#### Scenario: 合法快照随工作卡声明并经 work show 读回

- **WHEN** 用 `facet work declare` 声明 `capabilitySet` 为 `facet capability resolve` 产出的 `capability-set/1` 快照的 run card，再经 `facet work show` 读取同一任务
- **THEN** 声明成功且任务状态为 `pending`，`task.card.capabilitySet.digest` 与 resolve 输出一致，selected 能力 id 与 resolve 输出一致

#### Scenario: selected 被篡改或 schema 错误的快照在声明入口拒绝且不落任务

- **WHEN** 用 `facet work declare` 声明 `capabilitySet.selected` 被修改或 `capabilitySet.schema` 非 `capability-set/1` 的 run card
- **THEN** 命令非零退出并返回 `INVALID_CARD`（摘要不符信息含 `digest does not match`，schema 错误信息含 `schema`），store 中任务数为 0（不落任务记录）

### Requirement: 结算 evidence 与 ledger 仅对带快照卡写入 capabilitySet 引用

work 内核 SHALL 在结算写入 `evidence` 与 `ledger` 行时，若卡携带合法 `capabilitySet` 快照
MUST 写入 `capabilitySet{digest,goal,role,selected[]}`（selected 为选中能力 id 数组）；
若卡无快照则两处记录 MUST 不含 `capabilitySet` 字段。

#### Scenario: 结算 evidence 与 ledger 仅对带快照卡写入 capabilitySet 引用

- **WHEN** 一张带合法 `capabilitySet` 快照的卡与一张不带快照的卡由同一确定性 executor 在同一 tick 中结算
- **THEN** 两张卡均进入 `committed`；带快照卡的 `evidence` 与 `ledger` 记录各含 `capabilitySet{digest,goal,role,selected[]}`（digest/goal/role 与快照一致，selected 为能力 id 数组）；无快照卡的 `evidence` 与 `ledger` 记录均不含 `capabilitySet` 字段

### Requirement: pack manifest 能力声明经发布/安装共用校验并产出 declared 原子

`validatePackManifest`（发布/安装共用）SHALL 校验 `manifest.capabilities[]`：id/kind/ref/summary 必填，requires 仅引用同包声明，kind=skill/mcp 的 ref 必须在 manifest 的 skills/mcpServers 中存在；违规 MUST 被拒绝并以 `{error, entry, code}` 点名条目、键或引用。合法声明经 capability catalog MUST 产出 `origin: "declared"` 原子，requires 归一化为 `<packId>:<localId>`。

#### Scenario: 合法声明通过校验并产出 declared 原子，非法声明被点名拒绝

- **GIVEN** 一个 pack manifest 的 `capabilities[]` 声明合法能力（`id`/`kind`/`ref`/`summary` 齐全，`requires` 指向本包内能力，skill/mcp `ref` 在 manifest 声明中存在）
- **WHEN** 走 `validatePackManifest` 与 capability catalog
- **THEN** 声明通过校验并产出 `origin=declared` 原子；未知键（如 `capabilities[i].oops`）、不存在的 `requires`（如 `capabilities[i].requires` 含 `'ghost'`）、未在 manifest 声明的 skill/mcp `ref`（`capabilities[i].ref`）被拒绝并由校验器点名

### Requirement: 无 capabilities[] 的存量 pack 自动派生 derived 原子

没有 `capabilities[]` 的存量 pack manifest 经 capability catalog MUST 把未声明的每个 `skills[]` 与 `mcpServers[]` 派生为 `origin: "derived"` 原子且不跳过（`skipped=0`）；skill 未声明成本时按 `SKILL.md` 字节/3 向上取整并夹在 `120..20000`（`costSource: "estimated-bytes"`），缺正文时 cost 保持 null。

#### Scenario: 存量 pack 的每个 skill 与 MCP 都派生为 derived 原子

- **GIVEN** 一个存量 pack manifest 没有任何 `capabilities[]`
- **WHEN** 构建能力目录
- **THEN** 它的每个 `skills[]` 与 `mcpServers[]` 自动派生为 `origin=derived` 原子，skill 成本按 `SKILL.md` 字节/3 估算并夹在 `120..20000`（30B→120、90000B→20000、900B→300；无 SKILL.md 为 null），不被跳过

### Requirement: capability catalog 输出与 pack manifest 对账

`facet capability catalog --json` MUST 返回与 packs 目录一致的 `packs`、`count`、`declared`、`derived`、`skipped` 与 `atoms[]`：`count=declared+derived=atoms.length`、`skipped=[]`，每条 declared 原子的 `ref` 可在对应 manifest 找到。v0 基线快照（`4b0da68060`，`tide-guide` v1.14.0 12 条声明）MUST 得 16/35/12/23/0；仓库后续演进仍须保持对账等式。

#### Scenario: 仓库 packs 目录的 catalog 计数对账且 declared ref 可在 manifest 找到

- **GIVEN** 仓库 packs 目录（含 `tide-guide` 的能力声明）；v0 基线快照为 `tide-guide` v1.14.0 的 12 条声明
- **WHEN** 执行 `facet capability catalog --json`
- **THEN** v0 基线快照返回 `packs=16 / atoms=35 / declared=12 / derived=23 / skipped=0`，当前仓库 `packs/` 返回与各 manifest 独立统计一致的 `packs/atoms/declared/derived/skipped=0`（基线 5c215bb 为 23/60/17/43/0），且每条 declared 原子 `ref` 都能在 manifest 找到

### Requirement: `facet capability resolve` 按目标/岗位/预算装配最小充分能力集快照

`facet capability resolve --goal <text> --role <r> --json` MUST 输出 `capability-set/1` 快照：`selected` 逐条含 `id/pack/kind/ref/summary/cost/why/score`（岗位 `why=role`、触发词命中 `why=match`）；未命中原子进 `deferred(reason=no_match)`；权限未授予的原子进 `excluded(reason=permission)` 并列 `missing`；三桶 MUST 恰好划分目录原子；`budget.usedTokens` MUST 等于 selected 成本之和且 `≤ maxTokens`（缺省 12000），`registry.atomCount` 与桶总数一致。v0 基线快照（`4b0da68060`，`tide-guide` v1.14.0）上该命令 MUST 复现故事原文数字（见场景）。

#### Scenario: 混合目标按岗位与触发词装配出最小充分快照且目录原子全量账平

- **GIVEN** 仓库 `packs/` 目录，目标「来了一个新需求，想对齐目标判断该走 deep 还是 demo，然后走全流程」，岗位 `proposer`，预算缺省 8000；v0 基线为 `tide-guide` v1.14.0 的 12 条声明
- **WHEN** 执行 `facet capability resolve --goal … --role proposer --json`
- **THEN** `capabilitySet.selected` 含 `tide-explore(why=role)`、`tide-goal(why=role)`、`tide-flow(why=match,score=3)` 且成本与 `SKILL.md` 字节估算一致；`budget.usedTokens = selected 成本之和 ≤ 8000`；`deferred` 全为 `no_match`；`excluded` 含 `tide-guide:rbac-onboarding(reason=permission)`；三桶恰好划分目录原子；v0 基线快照锁定故事原文数字 `1926 / 1588 / 3611`、`usedTokens=7125`、`deferred=31`

### Requirement: 同输入 resolve 的摘要确定可复现，篡改 selected 条目即校验失败

相同输入（目标、岗位、权限、预算、目录）重复执行 `facet capability resolve --json` MUST 产出逐字节相同的快照与相同的 `sha256:` digest，且 `verifyCapabilitySetSnapshot(snapshot)` 返回 `{ok:true,errors:[]}`。对快照任一 `selected` 条目的字段（`id/pack/kind/ref/summary/cost/why/score` 等）做任意修改后，`verifyCapabilitySetSnapshot` MUST 返回 `ok=false` 且错误信息指出 `digest does not match`（digest mismatch）。

#### Scenario: 重复 resolve digest 相同，篡改 selected 后 verifyCapabilitySetSnapshot 报 digest mismatch

- **GIVEN** 同一次 resolve 的输入（目标、岗位、权限、预算、目录）
- **WHEN** 重复 resolve 或对快照任意改一个 selected 条目后再校验
- **THEN** 重复 resolve 的 digest 完全相同且快照逐字节一致；被改过的快照 `verifyCapabilitySetSnapshot` 返回 `ok=false` 并指出 digest mismatch

### Requirement: 声明权限的能力未授予即 excluded，显式授权后进入候选并可被选中

能力声明 `permissions`（如 `tide-guide:rbac-onboarding` 声明 `["rbac.onboarding"]`）时，resolve 未授予该权限 MUST 把该能力放进 `excluded`（`reason="permission"`，`missing` 列出缺失权限），不得丢弃或静默选入；显式传 `--allow-permission rbac.onboarding` 后该能力 MUST 离开 `excluded` 进入候选，并在目标命中时以 `why="match"` 进入 `selected`。

#### Scenario: 未授权时能力在 excluded(reason=permission)，加 --allow-permission 后进入候选并可被 selected

- **GIVEN** 仓库 `packs/tide-guide` 的 `rbac-onboarding` 能力声明 `permissions=["rbac.onboarding"]`，resolve 未授予该权限
- **WHEN** 加 `--allow-permission rbac.onboarding` 重新 resolve
- **THEN** 未授权时该能力在 `excluded`（`reason=permission`，`missing=["rbac.onboarding"]`）；授权后不在 `excluded`/`deferred`，进入候选并被 `selected`（`why=match`），快照校验通过

### Requirement: 必选能力成本超预算时结构化失败且不静默截断

`--require` 指定的必选能力声明成本合计超过 `--max-tokens` 时，`facet capability resolve` MUST 以非零退出码失败、must NOT 在 stdout 输出任何截断快照，并在 stderr 返回结构化 JSON：`{ok:false,error:{code:"CAPABILITY_BUDGET_EXCEEDED",details:{usedTokens,maxTokens,required[]}}}`，`usedTokens` MUST 等于必选能力成本之和、`maxTokens` 为传入预算、`required` 列出全部必选能力 id。

#### Scenario: --require 合计成本超 --max-tokens 时退出非零并返回 CAPABILITY_BUDGET_EXCEEDED

- **GIVEN** 必选能力（`--require tide-guide:tide-explore --require tide-guide:tide-goal --require tide-guide:tide-flow`）声明成本合计超过 `--max-tokens 1000`
- **WHEN** 执行 resolve
- **THEN** 退出非零并返回 `CAPABILITY_BUDGET_EXCEEDED`（`details` 含 `usedTokens` 与 `maxTokens` 及 `required[]`），stdout 没有任何截断快照，不静默截断必选能力
