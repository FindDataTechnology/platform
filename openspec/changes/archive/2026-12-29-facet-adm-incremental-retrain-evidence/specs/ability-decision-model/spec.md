# ability-decision-model Specification

## Purpose

ADM（Ability Decision Model）增量重训把 ability 变更纳入「registry 变更 → 固定 probe 冒烟 →
掉点超阈值派生重训卡（分层 replay + KL anchor）→ eval gate → active 指针切换」闭环：registry
digest 改变时先重放 50–100 条固定 probe，只有掉点超过阈值才派生重训 work 卡；未过 eval gate
前 active 指针不动，新适配器记录 parentAdapterId 与训练窗口。

## ADDED Requirements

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