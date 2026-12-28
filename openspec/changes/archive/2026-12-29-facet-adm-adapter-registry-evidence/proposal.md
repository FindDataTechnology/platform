---
lane: fix
stories:
  - us-adm-adapter-registry
---

# Change: facet-adm-adapter-registry-evidence

## Why

`ability-decision-model` 蓝图的 `us-adm-adapter-registry`（适配器与 registryDigest 绑定，可灰度可回滚）
已由基线 `72b832cc0a`（feat(adm): Phase 0 决策记录、数据集构建与 ADM 蓝图）落地：
`lib/adm-registry-smoke.js` 的 `registerRetrainedAdapter` / `promoteAdapter` / `rollbackAdapter`、
`facet/cli/adm-commands.mjs` 的 `facet adm adapter register|promote|rollback` 命令，以及
`test/adm-adapter-registry.test.mjs` 回归测试覆盖了带 baseModel / datasetDigest / registryDigest /
eval report 的候选适配器记录、candidate→shadow→canary→active 迁移与审计、active 指针与 rollback，
以及 registryDigest 训练覆盖校验。

但该故事的 `links.changes` 为空，openspec 下没有承载它的 change 与 `acceptance.yaml`，
实时缺口扫描仍把它列为 story gap；既有测试直接调用 `admMain`，缺少走真实 `facet` CLI 子进程
（`node facet/cli/facet.js adm adapter …`）的 `ac-adm-adapter-promote` 可复跑场景判据。

本 change 只补故事证据载体、可复跑场景探针与蓝图 links 登记：不改适配器生命周期行为与既有实现，
不改故事正文与 `status: draft`（不把故事标成 verified）。

## Stories

- `us-adm-adapter-registry` — 适配器与 registryDigest 绑定，可灰度可回滚（r-operator）。

## What Changes

1. `scripts/test-adm-adapter-registry.mjs`：参数化场景判据
   `--story us-adm-adapter-registry --scenario ac-adm-adapter-promote`，走真实
   `node facet/cli/facet.js adm adapter register|promote|rollback` CLI 子进程与隔离临时根：
   - 已过 eval gate 的候选适配器记录带 `baseModel` / `datasetDigest` / `registryDigest` /
     `eval.report` 与 gate 结果，初始 `status=candidate`，不移动 active 指针；
   - `promote --stage shadow|canary|active` 按 candidate→shadow→canary→active 逐级迁移并每步
     追加一条 append-only 审计（`adm/adapter-audit.jsonl`）；只有 active 推进 active 指针；
     跳级与未过 gate 的适配器被拒绝（`ADM_ADAPTER_STAGE_TRANSITION_INVALID` /
     `ADM_ADAPTER_GATE_REQUIRED`），记录/指针/审计不变；
   - registryDigest 不在训练覆盖内的适配器 promote 到 active 被拒绝
     （`ADM_ADAPTER_REGISTRY_UNCOVERED`），状态保持 canary、active 指针与审计不变；
     `coveredRegistryDigests` 覆盖当前 registry 时可推进到 active；
   - `rollback` 后 active 指针指回旧适配器且新旧适配器记录均保留，写 rollback 审计。
2. `openspec/changes/facet-adm-adapter-registry-evidence/acceptance.yaml`：1 条场景声明
   （`us-adm-adapter-registry.ac-adm-adapter-promote`，kind=command-succeeds）。
3. `specs/ability-decision-model/spec.md`：新增能力 delta，锁住适配器注册 / 灰度迁移 / 审计 /
   回滚 / registryDigest 覆盖约束的验收口径与场景。
4. 蓝图 `product-blueprints/ability-decision-model.yaml` 的 `us-adm-adapter-registry` 双侧登记
   `links.changes: [facet-adm-adapter-registry-evidence]`，版本 3→4 追加 history；
   `status: draft` 保持不变，verified 由 Tide 证据链判定。

## 判据口径

- 必须走真实 `facet` CLI 子进程（`node facet/cli/facet.js adm adapter …`），不直接调用
  `admMain` / 内部函数替代；状态文件、active 指针与审计均从隔离临时根落盘文件读回。
- registryDigest 来自临时 packs 目录的真实 `catalogFromPacksDir` + `registryDigestOf`；
  改 packs 触发 registryDigest 变化后再断言未覆盖的 active promote 被拒绝。
- 回滚必须同时断言：active 指针落盘指回旧适配器、新旧适配器记录文件均存在且评估信息保留、
  审计追加 action=rollback 条目。

## 非目标

- 不改 `lib/adm-registry-smoke.js` / `facet/cli/adm-commands.mjs` 的适配器生命周期行为；
- 不改 `product-blueprints/ability-decision-model.yaml` 的故事正文、`status: draft` 与其他故事；
- 不改历史归档 change。

## Impact

- 测试：`scripts/test-adm-adapter-registry.mjs`、`test/adm-adapter-registry.test.mjs`（既有回归）。
- 文档：`product-blueprints/ability-decision-model.yaml`、
  `openspec/changes/facet-adm-adapter-registry-evidence/*`、
  `openspec/specs/ability-decision-model/spec.md`。