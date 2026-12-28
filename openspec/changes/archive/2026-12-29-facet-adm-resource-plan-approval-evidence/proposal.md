---
lane: fix
stories:
  - us-adm-resource-plan-approval
---

# Change: facet-adm-resource-plan-approval-evidence

## Stories

- `us-adm-resource-plan-approval` — 训练资源计划：预估 → 人批 → 封顶 → 对账：作为 r-owner，希望在花 GPU 小时/钱之前看到预估与封顶，点确认后才跑，超了会停，事后可对账，以便训练成本是批过的数字，不是黑箱账单（r-owner / r-operator）。

## Why

`product-blueprints/ability-decision-model.yaml` 的 `us-adm-resource-plan-approval`（ac-adm-plan-approval / ac-adm-run-cap）所需行为已由上一批工作包（sprint-20261229-000715 pkt-058，提交 `ca8114cf14`，基线 `66aa4e32f1d191f5a7c95e0820b17c7277d39094`）落地：

- `lib/adm-resource-plan.js`：`resource-plan/1` 校验（`dataset.rows >= minRequiredRows`、`estimate.gpuMinutes`、`cap == estimate × 1.2`、非空 `gate`、`owner`）、`submitResourcePlan`（draft → `pending_approval`，原子落盘 `<root>/adm/plans/<planId>.json`，审计写 `plan-audit.jsonl`）、`decideResourcePlan`（同 action 重复幂等返回既有 decision）、`runAdmTrain`（仅接受 `approved`，否则 `ADM_PLAN_NOT_APPROVED` 且不写 run/alert/reconciliation；GPU 分钟 meter 到 cap 100% 强停 `over_budget` 并追加 `adm-alert/1` 到 `<root>/adm/alerts.jsonl`；结束后把 actual vs estimate 对账写回 `lastReconciliation` / `runs[]`，偏差 `> 20%` 产出 `resource-plan/1` 修订草稿）、`syncAdmPlanAttention`、`createAdmResourcePlanStore`。
- `lib/collab-attention.js` / `lib/collab-attention-sources.js` / `lib/collab-attention-actions.js`：`kind=adm.resource_plan` 待批项投影（`itemId=adm:plan:<planId>`、`sourceRef=adm:resource-plan:<planId>`、`owner`、`deadlineAt`）；approve/reject 回写 plan 状态并经由 `decideAttentionItem` 写一条 resolved `agent_messages` 决策，重复批准幂等只出一条决策。
- `facet/cli/adm-commands.mjs` / `facet/cli/facet.js`：`facet adm plan submit|list|show|approve|reject` 与 `facet adm train --plan <planId|plan.json>` 命令面。
- 既有验收测试 `test/adm-resource-plan.test.mjs`（6 条）与 PG 集成测试 `test/collab-attention-pg.test.mjs` 的 `adm.resource_plan` 用例覆盖两条场景。

但蓝图故事 `us-adm-resource-plan-approval` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描（`lib/goal-loop-scanner.js` `scanRepoGaps`）持续把这条 story 判定为 `no-carrier` 缺口，场景证据链无法闭合。本 change 只做验收收口：对照 Given/When/Then 核验当前行为、补齐可复跑场景探针与 story-evidence 载体、按仓库规范双侧登记，不改已经生效的实现，也不把故事 `status: draft` 手改为 `verified`。

本轮在当前 sprint 集成分支基线（已合入同蓝图 pkt-063 的 `facet-adm-adapter-registry-evidence`，蓝图 version 4、主规格含适配器 registryDigest 两条 Requirement）之上重新落地：证据载体与探针内容同前一次未合入的 pkt-076 提交一致，双向登记改为在 version 4 基础上递增到 5 并保留既有 `us-adm-adapter-registry` links，避免覆盖并行工作包已合入的蓝图与主规格改动。

## What Changes

1. 新增 `scripts/test-adm-resource-plan.mjs`：`us-adm-resource-plan-approval.ac-adm-plan-approval` / `.ac-adm-run-cap` 两条可执行场景判据（`--story us-adm-resource-plan-approval --scenario <id> | --all`，无参按 lane-skip 打印 usage 并退出 0）。真实调用 `facet/cli/adm-commands.mjs` 的 `admMain`（`facet adm plan submit|approve|reject`、`facet adm train --plan …`）、真实磁盘账本（`<root>/adm/plans/*.json`、`plan-audit.jsonl`、`alerts.jsonl`）与真实 `decideAttentionItem` 拍板编排器；attention / agent_messages 的 PG 存储以同契约内存替身注入（与既有 `test/adm-resource-plan.test.mjs` 一致）。任一断言不成立具名 fail 非零退出。
2. 新增 story-evidence 载体 change（按同批 pkt-063 惯例直接落在归档区 `openspec/changes/archive/2026-12-29-facet-adm-resource-plan-approval-evidence/`）：`.openspec.yaml`、`proposal.md`（frontmatter `stories:` + `## Stories`）、`acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`tasks.md`、`tasks.yaml` 与 `specs/ability-decision-model/spec.md`（ADDED Requirements，并入主规格）。
3. `openspec/specs/ability-decision-model/spec.md`：追加本故事的 3 条 Requirement（resource-plan/1 提交进入待批队列且未批不执行；已批准计划封顶执行、over_budget 告警与对账修订草稿；故事场景判据以真实实现的可复跑探针为证据并双侧登记），保留既有 4 条 Requirement 不动。
4. `product-blueprints/ability-decision-model.yaml`：为 `us-adm-resource-plan-approval` 追加 `links.changes: [facet-adm-resource-plan-approval-evidence]` 完成双侧登记；蓝图 version 4→5、updated 置 2026-12-29 并在 history 顶部追加 v5；`us-adm-adapter-registry` 既有 links 与 story 正文、验收场景、`status: draft` 均保持不变。

## 判据口径

- `ac-adm-plan-approval`：一份合法 `resource-plan/1`（dataset.rows 1200 ≥ minRequiredRows 1000、estimate 600、cap 720 = 600×1.2、gate 非空）经 `facet adm plan submit --file …` 提交 → 磁盘账本状态 `pending_approval` + `plan-audit.jsonl` 记 submit；attention queue 出现 1 条 `kind=adm.resource_plan` 的 pending 项，带 `sourceRef=adm:resource-plan:adm-plan-retrain`、`owner=owner@local`、`deadlineAt=提交时刻+24h`（通用采集器派生同形项）；未批 `facet adm train` 报 `ADM_PLAN_NOT_APPROVED` 且 plan 无 runs / 无对账 / 无告警；`facet adm plan approve` 经真实 `decideAttentionItem` 落 1 条决策 + 1 条 resolved `agent_messages`；重复批准幂等（同 `agentMessageId`，决策/消息/动作/审计各仍 1 条）；批准后反向 reject 被拒、重复 submit 报 `ADM_PLAN_STATE_CONFLICT` 不回退状态。非法 plan（dataset 不足 / cap≠estimate×1.2 / 空 gate）在提交前被指名拒绝。
- `ac-adm-run-cap`：已批准 plan 执行 `facet adm train --plan … --gpu-minutes 780`（cap 720 = 100%）→ 强停 `over_budget`（`stoppedReason=over_budget`）并写 `adm-alert/1`（`kind=adm.train.over_budget`、`severity=high`、`state=open`）到 `alerts.jsonl`；结束后 `reconciliation`（estimate 600 / cap 720 / actual 780 / delta 180 / deviationRatio 0.3 / exceedsTolerance=true）写回 plan 的 `lastReconciliation` 与 `runs[]`，偏差 30% > 20% 产出 `resource-plan/1` 修订草稿 `adm-plan-retrain-rev-1`（status=draft、revisionOf=原 planId、estimate 780、cap 936、不入 attention queue、未经批准不能执行）；恰好到 100% cap（600/500）→ over_budget + 告警但偏差恰 20%（不 >20%）不出草稿；1050/1000 正常 `completed`、无告警无草稿；注入 trainer 的 meter 到 cap 后拒绝继续计费。

## Non-goals

- 不改 `lib/adm-resource-plan.js`、`lib/collab-attention*.js`、`facet/cli/adm-commands.mjs`、`facet/cli/facet.js` 的运行时行为，不重实现资源计划账本/拍板/封顶/对账；
- 不改 `product-blueprints/ability-decision-model.yaml` 的故事正文、验收场景与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/archive/2026-12-29-facet-adm-resource-plan-approval-evidence/*`、`openspec/specs/ability-decision-model/spec.md`、`product-blueprints/ability-decision-model.yaml`。
- 测试：新增可复跑探针 `scripts/test-adm-resource-plan.mjs`；既有 `test/adm-resource-plan.test.mjs` 复跑佐证。
