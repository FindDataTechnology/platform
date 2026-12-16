# tide-steward-close Specification

## Purpose
TBD - created by archiving change tide-steward-two-tier-close. Update Purpose after archive.

## Requirements

### Requirement: steward 轮两级收口路径

steward 回合 SHALL 先尝试确定性收口：admit 可合且 merge 卡为 `ready`/`offered` 时，
直接以 `tide-regate --merged HEAD` 判定并收口 merge 卡（零 LLM 回合）；regate 判不过
时 MAY 起 LLM steward 回合兜底。`tide inspect --apply` SHALL 把「blocked merge 卡且
其 change 的 admit 现可合」转回 `ready`（写 `task.stale_merge_unblocked` 事件），使
下一拍 steward 的确定性收口可达。

#### Scenario: 确定性收口（正例）
- **WHEN** merge 卡 ready 且 admit 可合且交付已在树
- **THEN** regate --merged 判 pass，merge 卡 done，不消耗 LLM 回合

#### Scenario: stale blocked merge 被 heal（正例）
- **WHEN** merge 卡 blocked 但其 change 的 admit 已可合
- **THEN** inspect 把它转回 ready 并记事件；下一拍 steward 确定性收口

#### Scenario: regate 判不过走 LLM（负例兜底）
- **WHEN** merge 卡 ready 且 admit 可合但交付确不在树
- **THEN** regate 不落 done，steward LLM 回合接手
