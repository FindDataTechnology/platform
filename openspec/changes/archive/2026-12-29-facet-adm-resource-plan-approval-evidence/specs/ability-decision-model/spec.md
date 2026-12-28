# ability-decision-model Specification

## Purpose

ADM（Ability Decision Model）的训练资源计划（`resource-plan/1`）把训练成本纳入
「预估 → 人批 → 封顶 → 对账」闭环：提交前校验数据集规模、预估 GPU 分钟与封顶
（`estimate × 1.2`）及 gate；提交后进入统一 attention queue 等待人工批准，未批不执行；
获批后执行时按 GPU 分钟 meter 计费，达到 cap 100% 强停为 `over_budget` 并告警，结束后
actual vs estimate 对账写回，偏差 >20% 产出 estimate 修订草稿。

## ADDED Requirements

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
