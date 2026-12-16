# role-handoff Specification

## Purpose
TBD - created by archiving change tide-role-handoff. Update Purpose after archive.

## Requirements

### Requirement: Every role transition carries a structured handoff

岗位交接 SHALL 带结构化上下文，至少三层：判词回流（打回原因与审核判词进
下游 prompt）、交付摘要（review/verify 卡自动带上游实施交付）、会话交接
（每卡 settle 后落 handoff 文件供接续者读）。`TIDE_HANDOFF=0` 时全部关闭且
prompt 与现役字节等价；无上下文时不产空节（不把「没交接」写成「交接了空的」）。

#### Scenario: block reasons reach the rework round

- **GIVEN** 一张任务有 reviewer 的 BLOCK 判词（wave_reviews 行，reasons 含 文件:行号）
- **WHEN** 该任务被 rework/force-redo 重派
- **THEN** 新回合 prompt 的「上一轮打回原因」节含 verdict 与 reasons 原文
- **AND** `TIDE_HANDOFF=0` 时 prompt 与未注入版本字节等价

#### Scenario: delivery summary fills review/verify inputs automatically

- **GIVEN** 上游实施卡已 done（task.gate evidence 含 changedFiles）
- **WHEN** 同 change 的 review/verify 卡被 offer
- **THEN** `card.source.tide.inputs` 自动包含上游交付摘要条目
- **AND** plan 作者手写的 inputs 被保留（追加不覆盖）

#### Scenario: settle leaves a handoff the next role reads

- **GIVEN** 任一 lane 回合结束（pass 或 BLOCKED）
- **WHEN** 卡 settle
- **THEN** `openspec/changes/<change>/notes/handoff-<taskId>-<ts>.md` 落盘且含四节
  （做了什么/未决/下一步/动过文件）
- **AND** 下一岗 prompt 的 READ THESE FIRST 含该文件路径
- **AND** proposal 的 Open Questions 节非空时，所有卡 prompt 含该节
