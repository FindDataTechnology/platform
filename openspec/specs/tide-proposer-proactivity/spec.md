# tide-proposer-proactivity Specification

## Purpose
TBD - created by archiving change tide-proposer-proactive-round. Update Purpose after archive.

## Requirements

### Requirement: 缺口信号必须有消费者

`drive.proposal_suggestions` 事件存在缺口（gaps 非空）时，launcher SHALL 在
预定节拍（≥2h 一次）拉起 `--role proposer` 回合消费它；回合 MUST 受 WIP 闸约束
（每回合处理不超过 N 个领域，默认 2），产物 MUST 通过 openspec strict 并完成
first-dispatch 点火。gaps 为空时本拍 SHALL 不启动回合。

#### Scenario: 缺口存在时提案岗被拉起并点火
- **WHEN** 最近一次 `drive.proposal_suggestions` 的 gaps 非空且距上拍 ≥2h
- **THEN** launcher 起 proposer 回合，回合产出的 change 目录 strict 过并已在台账注册

#### Scenario: 无缺口不空烧（负例）
- **WHEN** gaps 为空
- **THEN** 本拍不启动 proposer 回合，无会话被开

#### Scenario: 单回合不超 WIP 闸
- **WHEN** gaps 有 9 个领域
- **THEN** 本回合只处理前 2 个（按稳定顺序），其余留给下一拍
