# tide-gate-ci-resolution Specification

## Purpose
TBD - created by archiving change tide-ci-ancestry-resolve. Update Purpose after archive.

## Requirements

### Requirement: 卡级 ci 判据用本地 ancestry 回落

当卡交付 commit 未被任何快照 commit message 提及时，gate 的 ci 判据 SHALL 回落
到本地 git ancestry：若该 commit 是某个**已绿**快照基线的祖先，按该快照的 CI 结果
给 verdict 并在 detail 标注 `resolvedVia: "ancestry"`。该回落 MUST 排在现有
snapshot-message 映射之后、unknown 之前，且 MUST NOT 改变主路径行为。

#### Scenario: 祖先 commit 解析成绿快照的 verdict
- **WHEN** 卡交付 commit 是最近一个绿快照基线（BUILD-INFO.baseCommit）的祖先
- **THEN** ci 判据给出该快照的 CI 结果（success → pass），detail.resolvedVia=ancestry

#### Scenario: 非祖先仍判 unknown（负例守卫）
- **WHEN** 卡交付 commit 不在任何已绿快照基线的历史内
- **THEN** ci 判据保持 unknown，绝不折算成 pass

#### Scenario: 主路径不变
- **WHEN** 存在恰好提及该 commit 的快照（snapshot-message 命中）
- **THEN** 判定结果与改动前逐字节一致，resolvedVia=snapshot-message
