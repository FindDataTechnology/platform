# tide-human-board delta

## ADDED Requirements

### Requirement: 看板三面可操作

attention 面 SHALL 允许展开任一卡片查看其事件时间线（按 at 倒序，至少含最近一条 gate 判词）；活动流 SHALL 支持按 change 与时间窗过滤（可组合，计数与响应 total 一致）；故事全景 SHALL 允许点开故事查看关联 change、gate/review 判词与场景证据覆盖（无证据如实标注）。

#### Scenario: attention 行展开时间线

- **WHEN** 在 attention 面展开一条 failed 卡片
- **THEN** 显示该卡事件时间线（at 倒序，含最近一次 gate 判词事件）

#### Scenario: 活动流组合过滤

- **WHEN** 选择 change=X 且时间窗=T 过滤活动流
- **THEN** 只剩同时满足两者的行，条数等于响应 total；清空过滤恢复全量

#### Scenario: 故事点开可追溯

- **WHEN** 点开故事全景中某故事
- **THEN** 显示其关联 change、gate/review 判词与场景证据覆盖，无证据的场景标「无证据」，并可跳转到该 change 的活动流
