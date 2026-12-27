---
lane: fix
stories:
  - us-adm-decision-dataset
---

# Change: facet-adm-decision-dataset-evidence

## Why

`ability-decision-model` 蓝图的 `us-adm-decision-dataset`（每次装配都成为可追溯的决策与训练样本）已由
基线实现（`72b832cc0a` feat(adm): Phase 0 决策记录、数据集构建与 ADM 蓝图）落地：
`packages/facet-kernel/src/adm-decision.js` 的 `adm-decision/1` 记录与 `decisionId` 幂等、
`packages/facet-kernel/src/capability-assembly.js` 的 `registryDigestOf`（全字段
`registry-version/1`）、`lib/capability-assembly-service.js` 的 `appendAdmDecision` /
`archiveCatalogSnapshot`、`facet/cli/work-commands.mjs` 在 `work declare --goal/--profile`
事务提交后写的 `kind=decision` 记录，以及 `lib/adm-dataset.js` + `facet/cli/adm-commands.mjs`
的 `facet adm dataset build`（`adm-dataset/1` manifest + `examples.jsonl`、G1–G4 质检门）。

但该故事没有 `links.changes`，openspec 下也没有承载它的 change 与 `acceptance.yaml`
（无活跃/已归档载体 change），Goal Loop 因而持续把它列为 story gap，两条 Given/When/Then
场景没有可复跑的判据。既有回归测试还存在环境隔离缺口：CLI 用例只清理了部分 `FACET_*`
变量，继承了调用方的 `FACET_WORK_STORE_URL` 时会连到共享 PG work book，看不到隔离临时根里
的声明/决策记录。

本 change 只补故事证据载体、可复跑场景判据、补齐记录里验收所引用的
`registry.registryDigest` / `decision.snapshotDigest` 别名并修正测试环境隔离：不改
Phase 0 已生效的装配/决策/数据集行为，不改故事正文与 `status: draft`（不把故事标成 verified）。

## Stories

- `us-adm-decision-dataset` — 每次装配都成为可追溯的决策与训练样本（r-operator）。

## What Changes

1. `scripts/test-adm-decision-dataset.mjs`：2 条参数化场景判据，全部走真实 CLI / 内核 / 落盘 work book：
   - `ac-adm-decision-record`：临时 packs 目录真实 `facet work declare --goal … --role planner`
     声明 run card，`work_records(kind=decision)` 存在一条 `adm-decision/1`，含 `state`
     （goal/goalHash/role）、`registry.registryDigest`、`decision.snapshotDigest`；同 task
     重放幂等不重复；`registryDigestOf` 对 summary/triggers/roles/permissions/cost 任一改动变 digest。
   - `ac-adm-dataset-manifest`：真实 `facet adm dataset build --since … --out …` 从一批带
     decision 与 settlement evidence 的卡产出 `adm-dataset/1` 的 `manifest.json` +
     `examples.jsonl`（datasetDigest/counts/splits/distribution/registryDigests）；
     `verifyCapabilitySetSnapshot` 不 ok 与 digest 不匹配样本被剔除并计数；G1–G4 任一不过
     → 非零退出且不出包（G1/G2/G3 走真实 CLI，G4 走 `evaluateAdmGates` 同态泄漏输入）。
2. `packages/facet-kernel/src/adm-decision.js`：记录补齐 `registry.registryDigest` 与
   `decision.snapshotDigest`（与 canonical digest 一致，`validateAdmDecisionRecord` 校验别名篡改）。
3. `test/adm-decision-record.test.mjs` / `test/adm-dataset.test.mjs`：CLI 子进程环境清理
   `FACET_WORK_STORE_URL` / `FACET_PACKS_DIR` / `FACET_WORK_PROJECTS` / `FACET_ROOT` / `FACET_ADM`，
   显式 `--root` 走隔离 sqlite work book。
4. `openspec/changes/facet-adm-decision-dataset-evidence/acceptance.yaml`：2 条 dotted 场景声明
   （`us-adm-decision-dataset.ac-adm-decision-record` / `us-adm-decision-dataset.ac-adm-dataset-manifest`）。
5. `specs/ability-decision-model/spec.md`：新增能力 delta，锁住两条验收口径与场景。
6. 蓝图 `product-blueprints/ability-decision-model.yaml` 的 `us-adm-decision-dataset` 双侧登记
   `links.changes: [facet-adm-decision-dataset-evidence]`，版本 1→2 追加 history；
   `status: draft` 保持，verified 由 Tide 证据链判定。

## 判据口径

- 声明路径必须用真实 `facet work declare --goal/--role` 子进程（临时 packs 目录 + 真实
  manifest 与 SKILL.md），不手工捏造 digest；读回必须经真实 work store 的
  `listRecords("decision")`，`validateAdmDecisionRecord` 返回 `{ok:true, errors:[]}`。
- `registryDigestOf` 敏感性逐字段改 summary/triggers/roles/permissions/cost 断言 digest 变。
- 数据集路径必须走真实 `facet adm dataset build --since …` CLI；`--since` 窗口外的
  decision 不得进样本；坏样本（verify 不 ok / digest 不匹配）必须进 counted rejections
  而不是样本；四个质检门任一失败都要断言非零退出 + `ADM_DATASET_GATE_FAILED` + 输出目录不存在。

## 非目标

- 不改 Phase 0 的 `adm-dataset/1` 构建算法、门阈值与 `facet work declare` 行为；
- 不改 `product-blueprints/ability-decision-model.yaml` 的故事正文与 `status: draft`；
- 不改历史归档 change。

## Impact

- 内核：`packages/facet-kernel/src/adm-decision.js`（记录别名 + 校验）、
  `packages/facet-kernel/src/adm-decision.test.js`。
- 文档：`product-blueprints/ability-decision-model.yaml`、
  `openspec/changes/facet-adm-decision-dataset-evidence/*`。
- 测试：`scripts/test-adm-decision-dataset.mjs`、`test/adm-decision-record.test.mjs`、
  `test/adm-dataset.test.mjs`。