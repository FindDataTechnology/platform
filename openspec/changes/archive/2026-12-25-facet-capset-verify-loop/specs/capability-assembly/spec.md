# Spec Delta

## Purpose

Verification results feed back into the capability system: capability-set snapshots stored on settled work records are attributed per capability (selection, execution entry rate, acceptance pass rate, deferred/excluded distributions, declared cost vs real usage tokens), and the attribution is turned into human-approval revision drafts for the four object kinds — capability manifest, resources, team profiles and the verification system itself.

## ADDED Requirements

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