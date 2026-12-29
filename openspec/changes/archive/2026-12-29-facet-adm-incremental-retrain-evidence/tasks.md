# Tasks

## 1. 故事证据载体与双侧登记

- [x] 1.1 复核既有实现与验收场景对应关系：`lib/adm-registry-smoke.js`（`runAdmRegistryDiff`、`runAdmRegistryPatrol`、`loadFixedProbeSet`/`replayFixedProbes`、`composeRetrainDatasetRecipe`、`composeKlAnchorConfig`、`registerRetrainedAdapter`）、`lib/adm-smoke-probes.json`（64 条固定 probe）、`facet/cli/adm-commands.mjs`（`facet adm registry diff` / `facet adm adapter register`）、`scripts/tide-drive.mjs` 巡检接线与既有 `test/adm-registry-smoke.test.mjs`、`test/adm-adapter-registry.test.mjs`
- [x] 1.2 新增 `scripts/test-adm-registry-smoke.mjs`：`us-adm-incremental-retrain.ac-adm-registry-smoke` 可复跑场景判据（真实 `node facet/cli/facet.js adm registry diff|adapter register` CLI 子进程 + 仓库固定 probe 集 64 条 + 隔离 sqlite work book + 真实 `runAdmRegistryPatrol`；覆盖 minor 变更不掉点不派生、breaking 变更掉点 6.25% > 5% 派生带 25% 分层 replay + KL anchor 的重训卡、未过 eval gate active 指针逐字节不动、过 gate 后切换并记录 parentAdapterId + trainingWindow、越界 replay-ratio 拒绝与巡检路径）
- [x] 1.3 新增 story-evidence 载体 change（按同批 pkt-063 / pkt-076 证据 change 惯例直接落归档区 `openspec/changes/archive/2026-12-29-facet-adm-incremental-retrain-evidence/`）：`.openspec.yaml`、`proposal.md`（frontmatter `lane: fix` + `stories:`）、`acceptance.yaml`、`tasks.md`、`tasks.yaml` 与 `specs/ability-decision-model/spec.md`（3 条 ADDED Requirements）
- [x] 1.4 `openspec/specs/ability-decision-model/spec.md` 追加本故事 3 条 Requirement（保留既有 9 条 Requirement 不动）
- [x] 1.5 `product-blueprints/ability-decision-model.yaml` 为 `us-adm-incremental-retrain` 追加 `links.changes: [facet-adm-incremental-retrain-evidence]`（version 5→6、updated 2026-12-29、history 顶部追 v6；保留 `us-adm-adapter-registry` / `us-adm-resource-plan-approval` 既有 links，status 保持 draft，不改故事正文与验收场景）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-adm-registry-smoke.mjs --story us-adm-incremental-retrain --scenario ac-adm-registry-smoke` 与 `--all`（均 pass，exit 0；无参 lane-skip 打印 usage exit 0；未知参数 exit 2）
- [x] 2.2 复跑既有 `node --test test/adm-registry-smoke.test.mjs test/adm-adapter-registry.test.mjs`（全绿）
- [x] 2.3 实跑 `node scripts/check-story-acceptance-decl.mjs facet-adm-incremental-retrain-evidence`（归档前活跃区校验通过）与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-decision-model.yaml`
- [x] 2.4 实跑 `openspec validate facet-adm-incremental-retrain-evidence --strict`（归档前）与 `openspec validate ability-decision-model --strict`
- [x] 2.5 复跑 `scanRepoGaps` 确认 `us-adm-incremental-retrain` 不再被判为 no-carrier story gap；实跑 `git diff --check` 与 `node --check scripts/test-adm-registry-smoke.mjs`

## Workflow follow-up

- 本 change 以 story-evidence 载体直接落归档区（同 `2026-12-29-facet-adm-adapter-registry-evidence` / `2026-12-29-facet-adm-resource-plan-approval-evidence` 布局），3 条 ADDED Requirements 已按 openspec 合并格式并入 `openspec/specs/ability-decision-model/spec.md`（不保留 delta 头与 Purpose，仅追加 Requirement 节）。
- 故事保持 `draft`，由 Tide gate/verdict 按归档证据结算是否 verified；不手改蓝图 story 的 status。