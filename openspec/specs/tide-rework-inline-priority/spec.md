# tide-rework-inline-priority Specification

## Purpose
TBD - created by archiving change tide-rework-inline-priority. Update Purpose after archive.

## Requirements

### Requirement: Rework candidates rank inside the main pool round

主轮（不带 `--rework` 的 drive 轮）的候选集 MUST 同时包含 rework 候选（与独立
--rework 轮完全相同的谓词：blocked review/verify 判词、非 merge 占位、非
ci-only-blocked、树已变更或 stale implement 超过 45 分钟），并进入同一次
`rankDispatchable` 混排，使 `MODE_RANK.rework = 0` 在任何槽位紧张的一拍里
真实生效：修打回的 change 先于发新活的 change 拿到槽位。

#### Scenario: mixed candidates put rework first

- **GIVEN** 某轮同时有 2 个 rework 候选（change 各有 blocked review 判词）与 3 个 pool 候选，limit 为 3
- **WHEN** 主轮 rankDispatchable 混排并截断
- **THEN** slice 内的 3 个 launch 全部是 rework 候选，pool 候选全部落在具名 skip
- **AND** skip 行以「no free slot this round」具名出现，不静默消失

#### Scenario: no judgement means no rework candidate

- **GIVEN** 一个 change 的 review/verify 卡全部 done
- **WHEN** 主轮计算候选集
- **THEN** 该 change 只产生 pool 候选，不产生 rework 候选
- **AND** 独立 --rework 轮保留为兜底，重复候选由 in-flight guard 自然跳过
