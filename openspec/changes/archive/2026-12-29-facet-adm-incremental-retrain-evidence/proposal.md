---
lane: fix
stories:
  - us-adm-incremental-retrain
---

# Change: facet-adm-incremental-retrain-evidence

## Stories

- `us-adm-incremental-retrain` — ability 变更 → 冒烟 → 重训（replay + KL）→ 评测门 → 生效：作为 r-operator，希望 ability 新增/改版后自动判断要不要重训，重训也带旧数据 replay 与 KL 锚，以便能力常常变、模型不退化也不被每次变更拖着全量重训（r-operator / facet）。

## Why

`product-blueprints/ability-decision-model.yaml` 的 `us-adm-incremental-retrain`（`ac-adm-registry-smoke`）所需行为已由既有提交落地：

- 提交 `1f78a582bc`（sprint-20261228-050725 pkt-066）新增 `lib/adm-registry-smoke.js`（`runAdmRegistryDiff` / `runAdmRegistryPatrol` / `loadFixedProbeSet` / `replayFixedProbes` / `composeRetrainDatasetRecipe` / `composeKlAnchorConfig` / `registerRetrainedAdapter`）、`lib/adm-smoke-probes.json`（64 条固定 probe）、`facet/cli/adm-commands.mjs` 的 `facet adm registry diff` / `facet adm adapter register`、`scripts/tide-drive.mjs` 的巡检接线与 `test/adm-registry-smoke.test.mjs`；
- 后续 `73e818f57b` 等提交补齐 `promoteAdapter` / `rollbackAdapter` 与 `facet adm adapter promote|rollback`（`us-adm-adapter-registry` 已由 `facet-adm-adapter-registry-evidence` 登记），本故事复用其 eval gate 与 active 指针同一条落盘路径。

但 `us-adm-incremental-retrain` 的 `links.changes` 为空，openspec 下没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描（`lib/goal-loop-scanner.js` `scanRepoGaps`）仍把它列为 `no-carrier` story gap；既有测试主要直接调用库函数（只有一条走进程内 `admMain`），缺少走真实 `facet` CLI 子进程（`node facet/cli/facet.js adm registry diff` / `adm adapter register`）与真实固定 probe 集的 `ac-adm-registry-smoke` 可复跑场景判据。

本 change 只补故事证据载体、可复跑场景探针与蓝图 links 登记：不改 `lib/adm-registry-smoke.js` / `facet/cli/adm-commands.mjs` 的运行时行为，不改故事正文与 `status: draft`（不把故事标成 verified）。

## What Changes

1. 新增 `scripts/test-adm-registry-smoke.mjs`：参数化场景判据 `--story us-adm-incremental-retrain --scenario ac-adm-registry-smoke`（`--all` 同跑；无参按 lane-skip 打印 usage 并退出 0），走真实用户面：
   - 复制仓库 `packs/tide-guide` + `packs/architecture-artifacts` 到隔离临时目录，直接使用仓库固定 probe 集 `lib/adm-smoke-probes.json`（64 条，50–100 内，digest 稳定）；`--root` 隔离临时根 + sqlite work book（显式测试夹具）。
   - 基线 `node facet/cli/facet.js adm registry diff` 建立观测状态（`baselineEstablished=true`，probeCount=64，score=1，drop=0，不建 active 指针）；随后 `facet adm adapter register` 注册根适配器 `adm-parent`（过 eval gate 成为 active）并记录 active 指针原始字节。
   - 新增 capability atom `gamma` 使 registryDigest v1→v2：再跑 `registry diff` → 重放同批 64 条固定 probe，score 恒 1、drop 0 ≤ 阈值 0.05 → 不派生重训卡（`reason=drop_within_threshold`），work book 无新任务，active 指针逐字节不变。
   - 改 `tide-dispatch` 的 triggers/provides 使 registryDigest v2→v3：`registry diff` → 重放 64 条固定 probe（60 通过 / 4 失败，score 0.9375，baseline 1，drop 0.0625 > 阈值 0.05）→ 才派生重训 work 卡并落盘 sqlite work book（`input.kind=adm.retrain`、`adm-retrain-card/1`）：dataset=`adm-retrain-dataset/1` 且 replayRatio=0.25（硬约束 ∈ [0.2, 0.3]）、`replay.stratified=true`、分层维度 `["verdict","domain"]`、freshRatio=0.75，KL anchor=`adm-kl-anchor/1`（`enabled=true`、`parentAdapterId=adm-parent`、`reference=parent_adapter_logits`、coefficient=0.5、temperature=2）；卡内同时记录 `parentAdapterId` 与 `trainingWindow`（`adm-training-window/1`）；active 指针仍逐字节不变。
   - `facet adm adapter register` 未过 eval gate 的新适配器：`status=candidate`、`gate.ok=false`、`activated=false`、active 指针逐字节不变；适配器记录文件仍保留 `parentAdapterId=adm-parent` 与 `trainingWindow`（schema/since/until）。
   - 过 eval gate 的新适配器：active 指针才推进到 `adm-retrain-1`（`previousActiveAdapterId=adm-parent`），新适配器记录 `parentAdapterId` 与训练窗口，旧适配器记录 `adm-parent.json` 保留。
   - `--replay-ratio 0.5` 超出 20–30% 被 CLI 边界拒绝（exit 2，`USAGE`），active 指针不变。
   - 巡检路径 `runAdmRegistryPatrol`：默认 disabled 不写任何文件；启用后基线 `unchanged`、`minIntervalMs` 内 `throttled`、掉点超阈值 `action=retrain_derived` 并派生带 replay/KL anchor 的重训卡入 sqlite work book，全过程不创建/移动 active 指针。
2. 新增 `acceptance.yaml`：1 条场景声明（`us-adm-incremental-retrain.ac-adm-registry-smoke`，kind=command-succeeds，target 指向探针命令，expect=pass）。
3. 新增 `specs/ability-decision-model/spec.md`（ADDED Requirements，归档时并入主规格）：registryDigest 变更先重放固定 probe 且掉点超阈值才派生带 replay/KL anchor 的重训卡；未过 eval gate 前 active 指针不动且新适配器记录 parentAdapterId 与训练窗口；故事场景判据以可复跑探针为证据并双侧登记。
4. 蓝图 `product-blueprints/ability-decision-model.yaml` 的 `us-adm-incremental-retrain` 双侧登记 `links.changes: [facet-adm-incremental-retrain-evidence]`，version 5→6 并在 history 顶部追加 v6；`status: draft` 与故事正文/验收场景均保持不变，保留其他故事既有 links。

## 判据口径

- 必须走真实 `facet` CLI 子进程（`node facet/cli/facet.js adm registry diff|adapter register`），状态文件（`<root>/adm/registry-state.json`、`<root>/adm/active-adapter.json`、`<root>/adm/adapters/<id>.json`）与 sqlite work book（`<root>/work/work.sqlite`）都从隔离临时根读回。
- 固定 probe 集为仓库自带 `lib/adm-smoke-probes.json`（64 条，50–100 内），断言 `smoke.probeSetDigest` 等于 `loadFixedProbeSet().digest`；掉点阈值默认 0.05，minor 变更 drop 0 不派生、breaking 变更 drop 0.0625 才派生。
- 重训卡 dataset 的 replayRatio 硬约束 [0.20, 0.30]（CLI 越界 `--replay-ratio 0.5` 以 `USAGE` exit 2 拒绝），分层 replay 与 KL anchor 配置从 CLI JSON 与 work book 卡内 `input.retrain` 双向核对。
- active 指针「未过 eval gate 前不动」以字节级比较 `active-adapter.json` 原文断言；过 gate 后才切换且保留旧适配器记录；新适配器记录含 parentAdapterId 与 trainingWindow。

## 非目标

- 不改 `lib/adm-registry-smoke.js`、`lib/adm-smoke-probes.json`、`facet/cli/adm-commands.mjs`、`facet/cli/facet.js`、`scripts/tide-drive.mjs` 的运行时行为；
- 不改 `product-blueprints/ability-decision-model.yaml` 的故事正文、验收场景与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改历史归档 change，不联网、不接触生产凭据，不写共享 work 台账（仅隔离临时根上的 sqlite 测试夹具）。

## Impact

- 测试：新增可复跑探针 `scripts/test-adm-registry-smoke.mjs`；既有 `test/adm-registry-smoke.test.mjs`、`test/adm-adapter-registry.test.mjs` 复跑佐证。
- 文档/规格：`openspec/changes/archive/2026-12-29-facet-adm-incremental-retrain-evidence/*`、`openspec/specs/ability-decision-model/spec.md`、`product-blueprints/ability-decision-model.yaml`。