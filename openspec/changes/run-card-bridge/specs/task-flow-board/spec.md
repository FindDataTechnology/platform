# Spec Delta

## ADDED Requirements

### Requirement: 板面读得出完成时间、质量、成本三项

流转面 SHALL 为一每张卡片提供三项读数：完成时间（从 `flow.stakedAt` 到 `flow.verdict.at` 的耗时）、完成质量（`flow.verdict.outcome`，无裁定为 `unknown`）、完成成本（来自统一账本归属，未接线时为 `unknown`）。三项 MUST 由读模型从卡片自身与账本读数算出，MUST NOT 由展示层估算，MUST NOT 用 `0` 代填算不出的项。

成本未接账本时 SHALL 显示 `unknown` 并给出原因；MUST NOT 从 token 数反推一个金额。三项读数 MUST NOT 改变五档分栏、四个动词或任务真相。

#### Scenario: 有裁定时质量可读

- **WHEN** 卡片已有一次 `pass` 裁定且 `stakedAt` 与 `verdict.at` 都存在
- **THEN** 读模型给出耗时秒数与质量 `pass`
- **AND** 成本为 `unknown`（若账本未接线）并带原因

#### Scenario: 无裁定不冒充

- **WHEN** 卡片执行结束但尚未签收
- **THEN** 质量为 `unknown`
- **AND** 不显示为 `pass`
