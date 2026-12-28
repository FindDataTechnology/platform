# Tasks

## 1. 故事证据载体与双侧登记

- [x] 1.1 复核既有实现与验收场景对应关系：`lib/adm-resource-plan.js`（`resource-plan/1` 校验、`submitResourcePlan`、`decideResourcePlan`、`runAdmTrain` cap 强停 + 告警 + 对账 + >20% 修订草稿、`syncAdmPlanAttention`）、`lib/collab-attention-sources.js`（`adm.resource_plan` 待批项投影）、`lib/collab-attention-actions.js`（approve/reject 回写 plan 与 agent_messages resolved）、`facet/cli/adm-commands.mjs`（`facet adm plan submit|list|show|approve|reject` / `facet adm train`）与既有 `test/adm-resource-plan.test.mjs`、`test/collab-attention-pg.test.mjs`
- [x] 1.2 新增 `scripts/test-adm-resource-plan.mjs`：`us-adm-resource-plan-approval.ac-adm-plan-approval` / `.ac-adm-run-cap` 两条可执行场景判据（真实 `admMain` + 磁盘账本 + `decideAttentionItem` 编排器；attention / agent_messages PG 存储以同契约内存替身注入）
- [x] 1.3 新增 story-evidence 载体 change（按同批 pkt-063 证据 change 惯例直接落在归档区 `openspec/changes/archive/2026-12-29-facet-adm-resource-plan-approval-evidence/`）：`.openspec.yaml`、`proposal.md`、`acceptance.yaml`、`tasks.md`、`tasks.yaml`、`specs/ability-decision-model/spec.md`
- [x] 1.4 `openspec/specs/ability-decision-model/spec.md` 追加本故事 3 条 Requirement（保留 pkt-063 已合并的 4 条 Requirement 不动）
- [x] 1.5 `product-blueprints/ability-decision-model.yaml` 为 `us-adm-resource-plan-approval` 追加 `links.changes: [facet-adm-resource-plan-approval-evidence]`（在已合入 pkt-063 的 version 4 基础上 version 4→5、updated 2026-12-29、history 顶部追 v5；保留 `us-adm-adapter-registry` 既有 links，status 保持 draft，不改故事正文与验收场景）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-adm-resource-plan.mjs --story us-adm-resource-plan-approval --scenario ac-adm-plan-approval` 与 `--scenario ac-adm-run-cap`（两条均 pass，exit 0；`--all` 亦 pass；无参 lane-skip 打印 usage exit 0）
- [x] 2.2 复跑既有 `node --test test/adm-resource-plan.test.mjs`（6 pass / 0 fail）
- [x] 2.3 实跑 `node scripts/check-story-acceptance-decl.mjs facet-adm-resource-plan-approval-evidence`（归档区只扫活跃区时输出 no acceptance.yaml scenarios (ok)；归档前校验 acceptance.yaml 2 条声明有效）与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-decision-model.yaml`
- [x] 2.4 实跑 `git diff --check` 与 `node --check` 检查新增探针语法
- [x] 2.5 复跑 `scanRepoGaps` 确认 `us-adm-resource-plan-approval` 不再被判为 no-carrier story gap

## Workflow follow-up

- 本 change 以 story-evidence 载体直接落归档区（同 pkt-063 的 `2026-12-29-facet-adm-adapter-registry-evidence` 布局），3 条 ADDED Requirements 已按 openspec 合并格式并入 `openspec/specs/ability-decision-model/spec.md`（不保留 delta 头与 Purpose，仅追加 Requirement 节）。
- 故事保持 `draft`，由 Tide gate/verdict 按归档证据结算是否 verified；不手改蓝图 story 的 status。
