# ability-decision-model Specification

## Purpose
ADM（Ability Decision Model）把每次能力装配固化成可追溯的 `adm-decision/1` 决策记录，并从 work
台账的决策、结算 evidence 与 ledger 事实投影出带质检门的 `adm-dataset/1` 训练数据集；同时在
规则内核默认路径之上以可回退的 sidecar 选项打分器接入：`FACET_ADM=shadow` 时只记录 proposal
不改变生效快照，`FACET_ADM=enforce` 时仅接受通过 required / 依赖闭包 / 权限 / 预算 / 可选
上限硬约束的 proposal，任何异常或违反约束都回退规则快照并记录 `fallback.reason`。

## Requirements

### Requirement: work declare 自动装配后写一条可验证的 adm-decision/1 决策记录

work 命令行 SHALL 在通过 `facet work declare --goal … --role …` 自动装配 `capabilitySet` 的
声明事务提交后，向 work book 追加一条 `kind=decision` 的 `adm-decision/1` 记录；记录 MUST 含
`state`（goal / goalHash / role / budget）、`registry.registryDigest` 与 `decision.snapshotDigest`，
且 MUST 通过 `validateAdmDecisionRecord`。同一 task 在相同 snapshot 与 registry 上重放声明 MUST
幂等返回既有记录而不追加重复行；`registryDigestOf` MUST 在任一 atom 的 summary、triggers、
roles、permissions、cost 改动时产生不同 digest。

#### Scenario: declare 产物写入 kind=decision 且重放幂等

- **GIVEN** 一张经 `facet work declare --goal … --role planner` 自动装配 `capabilitySet` 的 run card
- **WHEN** 声明事务提交后读取 work store 的 `decision` 记录，并重放同一 task 声明
- **THEN** 存在且仅存在一条 `adm-decision/1` 记录，`state.goal/role/goalHash` 齐备，
  `registry.registryDigest` 等于 `registryDigestOf` 的 digest，`decision.snapshotDigest`
  等于声明的 `capabilitySet.digest`；重放返回 `deduped=true, persisted=false` 且记录数仍为 1；
  `registryDigestOf` 对 summary/triggers/roles/permissions/cost 任一改动均改变

### Requirement: work 台账投影出带质检门的 adm-dataset/1 数据集包

`facet adm dataset build` SHALL 从 work store 中带 decision 与 settlement evidence 的卡按
`--since/--until/--domain` 过滤并投影出 `adm-dataset/1` 的 `manifest.json` 与 `examples.jsonl`，
manifest MUST 含 `datasetDigest`、`counts`、`splits`、`distribution` 与 `registryDigests`。
样本的 `verifyCapabilitySetSnapshot` 不 ok 或 snapshot digest 与 decision 不匹配时 MUST 被剔除并
计入 rejected counts/reasons，不得静默进入样本；质检门 G1–G4 任一不过时命令 MUST 非零退出、
返回 `ADM_DATASET_GATE_FAILED` 且 MUST NOT 写出数据集包。

#### Scenario: since 窗口产出 manifest + examples 且坏样本被剔除计数

- **GIVEN** 一批通过真实 declare 产生 `adm-decision/1` 并带 settlement evidence/ledger 的卡
- **WHEN** 执行 `facet adm dataset build --root … --out … --since … --json`（及含坏样本的批次）
- **THEN** 退出 0 产出 `manifest.json` + `examples.jsonl`：manifest 含 datasetDigest、counts、
  splits、distribution、registryDigests，`--since` 窗口外的 decision 不在样本中；verify 不 ok
  与 digest 不匹配的样本被剔除并分别在 rejectedReasons 计数；G1/G2/G3/G4 任一不过时
  非零退出且输出目录不存在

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

### Requirement: 适配器记录绑定 registryDigest 并支持灰度推进与回滚

`facet adm adapter register` SHALL 记录带 `baseModel`、`datasetDigest`、`registryDigest`、`eval` report
与 gate 结果的适配器记录；未过 eval gate 的记录 MUST 保持 `status=candidate` 且 MUST NOT 移动 active
指针。`facet adm adapter promote --id … --stage shadow|canary|active` SHALL 仅允许已过 eval gate 的
适配器按 `candidate→shadow→canary→active` 逐级迁移，每次迁移 MUST 追加 `adm-adapter-audit/1` 审计，
且只有 active 迁移推进 active 指针。`facet adm adapter rollback` SHALL 将 active 指针指回旧适配器、
保留新旧适配器记录并追加 rollback 审计。

#### Scenario: 候选适配器逐级 promote 并写审计，rollback 恢复旧适配器

- **GIVEN** 已过 eval gate 的候选适配器记录（含 baseModel / datasetDigest / registryDigest / eval report）
- **WHEN** 执行 `facet adm adapter promote --id … --stage shadow|canary|active` 与 `facet adm adapter rollback`
- **THEN** 状态按 candidate→shadow→canary→active 迁移并写审计；回滚后 active 指针指回旧适配器
  且旧适配器保留

### Requirement: registryDigest 不在训练覆盖内时禁止 promote 到 active

适配器训练覆盖（`registryDigest` / `coveredRegistryDigests`）不包含当前注册表的 `registryDigest` 时，
`facet adm adapter promote --stage active` MUST 以 `ADM_ADAPTER_REGISTRY_UNCOVERED` 拒绝，并 MUST NOT
改变适配器状态、active 指针或写迁移审计；覆盖当前 `registryDigest` 的适配器 SHALL 可正常推进到 active。

#### Scenario: 越界 registryDigest 的适配器被拒绝 promote 到 active

- **GIVEN** 适配器的训练 registryDigest 不在当前注册表 registryDigest 覆盖内且状态已到 canary
- **WHEN** 执行 `facet adm adapter promote --id … --stage active`
- **THEN** 命令非零退出并返回 `ADM_ADAPTER_REGISTRY_UNCOVERED`；适配器保持 canary、active 指针与审计不变

### Requirement: resource-plan/1 提交进入待批队列且未批不执行

`normalizeResourcePlan` / `submitResourcePlan` SHALL 校验 `resource-plan/1`（dataset.rows ≥ minRequiredRows、estimate、cap = estimate × 1.2、非空 gate），提交 MUST 把 `draft` 推进为 `pending_approval` 并落盘账本与审计，且 MUST 投影为 attention queue 的 `kind=adm.resource_plan` 待批项（含 sourceRef / owner / deadlineAt）。未批准 plan 调用 `runAdmTrain` / `facet adm train --plan …` MUST 以 `ADM_PLAN_NOT_APPROVED` 拒绝且不写 run / 告警 / 对账；批准 MUST 只写一条决策与一条 resolved `agent_messages`，重复批准 MUST 幂等。

#### Scenario: 合法 plan 提交进入 attention 待批队列，未批不执行，重复批准幂等

- **GIVEN** 一份 `resource-plan/1`（dataset.rows 1200 达到 minRequiredRows 1000、estimate 600、
  cap 720 = estimate×1.2、非空 gate、owner=owner@local）
- **WHEN** 执行 `facet adm plan submit --file … --json`；随后在未批状态执行
  `facet adm train --plan …`；再执行 `facet adm plan approve --id … --actor … --json` 两次
- **THEN** 提交后磁盘账本状态 `pending_approval` 且 `plan-audit.jsonl` 记 submit；attention queue
  出现 1 条 `kind=adm.resource_plan` 的 pending 待批项（`sourceRef=adm:resource-plan:adm-plan-retrain`、
  `owner=owner@local`、`deadlineAt=提交时刻+24h`），通用采集器派生同形项；未批 train 报
  `ADM_PLAN_NOT_APPROVED` 且无 run/告警/对账；首次批准后 plan `approved` 且有 1 条决策与 1 条
  resolved `agent_messages`（1 条 attention action）；重复批准 `idempotent=true` 且仍只有 1 条决策、
  1 条消息、1 条动作与 1 条审批审计；批准后反向 reject 报 `COLLAB_ATTENTION_ALREADY_DECIDED`、
  重复 submit 报 `ADM_PLAN_STATE_CONFLICT` 不回退状态；dataset 不足 / cap 不等于 estimate×1.2 /
  空 gate 的非法 plan 被 `ADM_PLAN_DATASET_INSUFFICIENT` / `ADM_PLAN_CAP_INVALID` /
  `ADM_PLAN_INVALID` 指名拒绝

### Requirement: 已批准计划封顶执行、over_budget 告警与对账修订草稿

`runAdmTrain` / `facet adm train --plan …` MUST 仅对 `approved` plan 执行，并以 GPU 分钟 meter
计费：用量达到 cap 100% MUST 强停为 `over_budget` 并向 `<root>/adm/alerts.jsonl` 追加
`adm-alert/1`（`kind=adm.train.over_budget`）；结束后 MUST 把 actual vs estimate 对账写回 plan
（`lastReconciliation` + `runs[]`），偏差 >20% MUST 产出 `resource-plan/1` 修订草稿
（`status=draft`、`revisionOf=原 planId`、cap=estimate×1.2，不自动提交/入队/执行）；偏差 ≤20%
MUST NOT 产出修订草稿。

#### Scenario: 执行到 cap 100% 强停 over_budget 并告警，对账偏差 >20% 产出修订草稿

- **GIVEN** 已批准 plan（estimate 600 GPU 分钟、cap 720 = estimate×1.2）
- **WHEN** 执行 `facet adm train --plan <planId> --gpu-minutes 780 --json`（达到/越过 cap 100%）
- **THEN** 运行强停为 `over_budget`（`run.stoppedReason=over_budget`），`alerts.jsonl` 落一条
  `adm-alert/1`（`kind=adm.train.over_budget`、`severity=high`、`state=open`、cap 720、actual 780）；
  对账写回 plan（`lastReconciliation.actualGpuMinutes=780`、`estimateGpuMinutes=600`、
  `deltaGpuMinutes=180`、`deviationRatio=0.3`、`exceedsTolerance=true`）；产出修订草稿
  `resource-plan/1`（`status=draft`、`revisionOf=原 planId`、`estimate.gpuMinutes=780`、
  `cap.gpuMinutes=936`，不在待批队列、未经批准 train 报 `ADM_PLAN_NOT_APPROVED`）；恰好 100% cap
  （600/500）同样 `over_budget`+告警但偏差恰 20% 不出草稿；1050/1000 正常 `completed` 无告警无草稿；
  注入 trainer 的 meter 到 cap 后拒绝继续计费

### Requirement: 故事场景判据以真实实现的可复跑探针为证据并双侧登记

`scripts/test-adm-resource-plan.mjs` SHALL 直接调用本仓真实实现（`admMain`、磁盘
`resource-plan/1` 账本与 `decideAttentionItem` 编排器）执行场景判据，断言不成立 MUST 具名 fail
非零退出；change `acceptance.yaml` MUST 以 `command-succeeds` 绑定两条故事场景并与蓝图
`links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs facet-adm-resource-plan-approval-evidence`
  与两条探针命令
- **THEN** 声明校验输出 `facet-adm-resource-plan-approval-evidence: 2 scenario declaration(s) valid`，
  两条探针分别输出 `pass us-adm-resource-plan-approval.ac-adm-plan-approval` /
  `pass us-adm-resource-plan-approval.ac-adm-run-cap` 并退出 0

### Requirement: registryDigest 变更先重放固定 probe，掉点超阈值才派生重训卡

`runAdmRegistryDiff` / `facet adm registry diff` 与巡检 `runAdmRegistryPatrol` SHALL 在
packs capability atoms 变化导致 `registryDigestOf` 变化时先重放 50–100 条固定 probe；掉点未超阈值
MUST NOT 派生重训卡，超阈值 MUST 派生重训 work 卡（`adm-retrain-card/1`），其 dataset MUST 含
20–30% 分层 replay 与 `adm-kl-anchor/1` KL anchor 配置，并记录 `parentAdapterId` 与
`trainingWindow`；任一触发路径 MUST NOT 创建或移动 active 适配器指针。

#### Scenario: registry 变更 → 固定 probe 重放 → 掉点超阈值派生重训卡且 active 指针不动

- **GIVEN** 隔离临时根与 copy 自仓库 `packs/tide-guide`、`packs/architecture-artifacts` 的 packs
  目录，仓库固定 probe 集 64 条（probeCount ∈ [50, 100]）；先经 `facet adm registry diff` 建立
  观测基线并注册已过 eval gate 的 active 根适配器 `adm-parent`
- **WHEN** 新增 capability atom `gamma` 使 registryDigest 变但 probe 不掉的变更执行
  `facet adm registry diff`；随后清空 `tide-dispatch` 的 triggers/provides 使 registryDigest 再变
  且固定 probe 掉点 4/64=6.25% > 阈值 5%，再执行 `facet adm registry diff` 与隔离根上的
  `runAdmRegistryPatrol`
- **THEN** 两次变更都重放同一 64 条固定 probe（`probeSetDigest` 稳定）；minor 变更 drop=0 ≤ 0.05
  → `retrainCard.derived=false` 且 work book 无新任务；breaking 变更 score=0.9375、baseline=1、
  drop=0.0625 > 0.05 → 派生重训 work 卡并落盘 sqlite work book（`input.retrain.schema=adm-retrain-card/1`、
  dataset.replayRatio=0.25 ∈ [0.2, 0.3]、`replay.stratified=true`、分层维度 `["verdict","domain"]`、
  freshRatio=0.75、klAnchor=`adm-kl-anchor/1` 且 `enabled=true`、`parentAdapterId=adm-parent`、
  `reference=parent_adapter_logits`、coefficient=0.5、temperature=2、卡内 `parentAdapterId` 与
  `trainingWindow.schema=adm-training-window/1` 齐备）；active 指针文件字节与触发前完全相同；
  `--replay-ratio 0.5` 越界被拒绝（exit 2 / `USAGE`）；巡检默认 disabled 不写文件，启用后按
  `minIntervalMs` 节流并在掉点超阈值时 `action=retrain_derived` 且不创建 active 指针

### Requirement: 未过 eval gate 前 active 指针不动，新适配器记录 parentAdapterId 与训练窗口

`registerRetrainedAdapter` / `facet adm adapter register` MUST 对每个（重）训练适配器记录
`parentAdapterId` 与 `trainingWindow` 并应用 eval gate：gate 未通过时 MUST 记录
`status=candidate`、`activated=false` 且 MUST NOT 改写 active 指针文件任何字节；gate 通过后
SHALL 把 active 指针推进到新适配器（保留 `previousActiveAdapterId` 与旧适配器记录），新适配器
记录 MUST 含 `parentAdapterId`（无父适配器时须显式 `rootBaseline:true`，否则以
`ADM_PARENT_REQUIRED` 拒绝）与 `trainingWindow`（`adm-training-window/1`、`since`/`until` 合法）。

#### Scenario: eval gate 不过不动 active 指针，过 gate 后才切换并记录父适配器与训练窗口

- **GIVEN** 已由 `facet adm adapter register` 写入并处于 active 的父适配器 `adm-parent`，以及其
  `active-adapter.json` 原始字节
- **WHEN** 依次执行 `facet adm adapter register` 注册 eval 报告失败的候选
  `adm-retrain-candidate-1` 与 eval 报告通过的 `adm-retrain-1`（均带 `parentAdapterId=adm-parent`
  与 `trainingWindow`）
- **THEN** 失败候选 `gate.ok=false`、`status=candidate`、`activated=false`，active 指针原文与
  父适配器激活时逐字节相同，记录文件仍含 `parentAdapterId=adm-parent` 与
  `trainingWindow.schema=adm-training-window/1`（since/until 一致）；通过者 `gate.ok=true`、
  `status=active`、`activated=true`，active 指针切到 `adm-retrain-1`
  （`previousActiveAdapterId=adm-parent`），新记录含 `parentAdapterId` 与训练窗口，旧记录
  `adm-parent.json` 保留

### Requirement: 增量重训场景判据以真实实现的可复跑探针为证据并双侧登记

`scripts/test-adm-registry-smoke.mjs` SHALL 以真实 `facet` CLI 子进程（
`node facet/cli/facet.js adm registry diff` / `adm adapter register`）、真实固定 probe 集
`lib/adm-smoke-probes.json`、隔离 sqlite work book 与真实 `runAdmRegistryPatrol` 执行场景判据，
断言不成立 MUST 具名 fail 非零退出；change `acceptance.yaml` MUST 以 `command-succeeds` 绑定
`us-adm-incremental-retrain.ac-adm-registry-smoke` 并与蓝图 `links.changes` 双侧登记。

#### Scenario: 场景判据可复跑且声明校验通过

- **WHEN** 运行 `node scripts/test-adm-registry-smoke.mjs --story us-adm-incremental-retrain --scenario ac-adm-registry-smoke`
  与 `node scripts/check-story-acceptance-decl.mjs facet-adm-incremental-retrain-evidence`
- **THEN** 探针输出 `pass us-adm-incremental-retrain.ac-adm-registry-smoke` 并退出 0；声明校验输出
  `facet-adm-incremental-retrain-evidence: 1 scenario declaration(s) valid`；无参运行按 lane-skip
  打印 usage 并退出 0
