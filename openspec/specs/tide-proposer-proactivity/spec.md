# tide-proposer-proactivity Specification

## Purpose
TBD - created by archiving change tide-proposer-proactive-round. Update Purpose after archive.

## Requirements

### Requirement: 缺口信号必须有消费者

`drive.proposal_suggestions` 事件存在缺口（gaps 非空）时，launcher SHALL 在
预定节拍（≥2h 一次）拉起 `--role proposer` 回合消费它；回合 MUST 受 WIP 闸约束
（每回合处理不超过 N 个领域，默认 2），产物 MUST 通过 openspec strict 并完成
first-dispatch 点火。gaps 为空时本拍 SHALL 不启动回合。

拉起回合前，launcher MUST 由 `scripts/tide-proposer-gate.mjs` 的判决决定本拍是否
点火，并把判决原样写进日志行；判决 MUST 区分两种执行形态：载体 change 目录
live 可读时走卡片回合（`mode=round`），载体只剩归档副本时走确定性脚本退路
（`mode=script`，`tide-proposer-sweep.mjs` + `drive --first-dispatch`）。
判决 SHALL 只认 `gaps` 轴；`depthGaps`/`storyGaps`/`evidenceGaps` 三条已退场轴
MUST NOT 单独触发点火。

#### Scenario: 缺口存在时提案岗被拉起并点火
- **WHEN** 最近一次 `drive.proposal_suggestions` 的 gaps 非空且距上拍 ≥2h
- **THEN** launcher 起 proposer 回合，回合产出的 change 目录 strict 过并已在台账注册

#### Scenario: 无缺口不空烧（负例）
- **WHEN** gaps 为空
- **THEN** 本拍不启动 proposer 回合，无会话被开

#### Scenario: 单回合不超 WIP 闸
- **WHEN** gaps 有 9 个领域
- **THEN** 本回合只处理前 2 个（按稳定顺序），其余留给下一拍

#### Scenario: 载体只剩归档副本时退到脚本回合
- **WHEN** 最新事件的 gaps 非空，而 `openspec/changes/tide-proposer-sweep` 不存在（只有 `openspec/changes/archive/*-tide-proposer-sweep` 副本）
- **THEN** `node scripts/tide-proposer-gate.mjs --repo <root> --change tide-proposer-sweep` 输出 `run script`，回合跑 `tide-proposer-sweep.mjs` 并用 `drive --first-dispatch` 点火，且不派发「读不到 proposal/tasks」的卡片回合

#### Scenario: 退场轴非空不点火（负例）
- **WHEN** 最新事件的 `gaps` 为空而 `depthGaps`/`storyGaps`/`evidenceGaps` 任一非空
- **THEN** 闸输出 `skip no_gaps`，本拍不建波次、不新增卡（`roundPlan` 传 `retirePaperAxes:true`，点火只会 `axis: none` 空转）

#### Scenario: 判决可复算
- **WHEN** 用同一份台账事件与同一载体目录状态复跑闸
- **THEN** 输出的 `<run|skip> <mode|reason>` 与上一拍日志里记下的那一行逐字相同
