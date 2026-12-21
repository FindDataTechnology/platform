# tide-plan-judge

## ADDED Requirements

### Requirement: 声明实施卡但缺判官段的计划必须合成判官卡

`normalizeTaskPlan`（或其消费侧）SHALL 对「含 ≥1 张 implement 卡且所有 implement
卡完整声明（files 非空）、但没有 review 或 verify 行、也未显式声明
`review_verify: combined`」的计划合成一张 `review-verify` 卡，其 needs 为该计划
全部 implement 卡 id 的并集；合成 MUST 打印一行可审计说明。显式声明判官行的计划
MUST NOT 被重复合成。admit 对含合成卡的计划 SHALL 把缺 review/verify 证据读作
「等待该卡结算」而非「计划缺失」。

#### Scenario: mixed 计划自动合成
- **WHEN** tasks.yaml 只声明实现卡（如 add-wave-close-liveness）
- **THEN** build 后存在 review-verify 卡，needs 覆盖全部实施卡；admit 提示等待而非缺段

#### Scenario: 显式判官声明不重复合成（负例）
- **WHEN** 计划已含 review 或 verify 行
- **THEN** 不合成新卡，行为与现状一致

#### Scenario: 显式 combined 保持原行为（负例）
- **WHEN** 计划声明 review_verify: combined
- **THEN** 走既有显式合并路径

#### Scenario: 零实施零判官不凭空造卡（负例）
- **WHEN** 计划既无 implement 也无判官行
- **THEN** 报缺卡（不合成空壳——那是 12-13 20:00 crash-loop 的形态）
