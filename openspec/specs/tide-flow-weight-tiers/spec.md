# tide-flow-weight-tiers Specification

## Purpose
TBD - created by archiving change tide-flow-weight-tiers. Update Purpose after archive.

## Requirements

### Requirement: Changes declare their flow weight and quick tier stays thin but audited

Each change proposal SHALL declare `tier: quick | full`（缺省 full）。`quick` tier
MUST be machine-validated against scope（白名单 ≤3 文件、不触碰调度与判据模式面、
不增删公开导出）and MUST NOT enter the review/verify/merge stages: its single
implement card settles on a passing four-check gate, while its ledger audit
surface（created/claimed/gate/settled events）remains identical to full-tier
cards.

#### Scenario: small reversible change settles through the quick tier

- **GIVEN** 一个 proposal 声明 `tier: quick`，白名单 2 个文件，改动不命中模式面
- **WHEN** tide 派发该 change
- **THEN** 只注册一张 implement 卡（无 review/verify/merge 卡）
- **AND** gate 四检通过即 settle，台账事件面与全流程卡同构

#### Scenario: quick tier refuses pattern-surface changes

- **GIVEN** 一个 change 白名单超 3 文件，或改动命中 `scripts/tide-*.mjs`、判据/闸文件、`constraints/`
- **WHEN** proposal 声明 `tier: quick`
- **THEN** 派发被拒并具名报错（`quick_scope_exceeded` / `quick_pattern_change`）
- **AND** 该 change 必须升级为 `tier: full` 才能派发

#### Scenario: default tier preserves today's behavior byte-for-byte

- **GIVEN** proposal 未声明 tier
- **WHEN** 既有 change 继续派发
- **THEN** 行为与现状字节等价（四卡全流程），既有 plan 解析测试零回归
