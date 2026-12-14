# tide-session-budget Specification

## Purpose
TBD - created by archiving change tide-budget-slot-discipline. Update Purpose after archive.

## Requirements

### Requirement: 排队卡不占 live 槽

串行派发 lane 的排队卡（offered 未开始）MUST NOT 计入 session_budget 的 live 计
数。任一时刻 open 会话数 SHALL 等于 running 卡数 + 本 run 已 admit 未 settle 的
卡数。预检 SHALL 只读（sessionBudgetStatus），MUST NOT 为预约写 session_budget 行。

#### Scenario: 三卡串行只有一槽
- **WHEN** 一个 lane 收到 3 张 offered 卡并串行派发
- **THEN** `SELECT COUNT(*) FROM session_budget WHERE closed_at IS NULL` = 1（首卡在跑），另两张 offered 不占槽

#### Scenario: 窗口计数不翻倍
- **WHEN** 同一张卡经过预检与真派发
- **THEN** 它在 `openedInWindow` 里只贡献 1（预检不落行）

### Requirement: refusal 唯一写入点

预算拒绝的台账行 SHALL 只由 admitSession 内部写入；预检 MUST NOT 写 refusal。

#### Scenario: 窗口拒绝只一条
- **WHEN** doubao 第 31 张卡被 `max-new-per-hour-for-harness` 拒绝
- **THEN** session_budget_refusals 只新增 1 行，taskId 与该卡一致

### Requirement: 现存集成 fixture 同步

改派发循环 MUST 同步修正依赖 batch admit 行序的集成测试 fixture（steward claim、
per-card pack），并在验收里点名。

#### Scenario: 两处 fixture 绿
- **WHEN** 跑 steward claim 与 per-card pack 的集成测试
- **THEN** 全绿，且 diff 里能看到 fixture 的显式改动
