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

### Requirement: 槽位有类型，紧急类可透支并发额度

`session_budget` SHALL 记录每个会话的 `slot_class`（`normal|merge|emergency`，
缺省/未知 = `normal`）。`normal` 卡的并发天花板 SHALL 仍是 `maxLive`；
`merge` 与 `emergency` 卡的天花板 SHALL 是 `maxEmergencyLive`（env
`TIDE_SESSION_MAX_EMERGENCY_LIVE`，缺省 `floor(maxLive × 1.15)`）。`normal`
卡 MUST NOT 占用透支额度——否则普通积压会立刻填满它，类标签失去意义。

#### Scenario: live=maxLive 时 normal 拒、merge 放行
- **WHEN** `maxLive=2, maxEmergencyLive=3`，已有 2 个 normal 会话存活，再 admit 一张 normal 与一张 merge
- **THEN** normal 卡返回 `ok=false, reason="max-live-sessions"`；merge 卡返回 `ok=true`，且 `sessionBudgetStatus().liveByClass.merge === 1`

#### Scenario: merge 也不能超过 maxEmergencyLive
- **WHEN** live 已达 `maxEmergencyLive`，再 admit 一张 merge 卡
- **THEN** 返回 `ok=false, reason="max-live-sessions"`（具名拒绝，不是静默丢弃）

#### Scenario: normal 不得借用透支额度
- **WHEN** live=maxLive 但 `emergencyHeadroom > 0`
- **THEN** normal 卡的 admit 仍被拒

#### Scenario: 旧调用者行为不变
- **WHEN** 调用方不传 `slotClass`
- **THEN** 该会话按 normal 判，落库 `slot_class='normal'`，拒绝原因与拒前行为一致

### Requirement: 卡到类的映射与读面

steward 合并回合（plan 的 merge 占位卡或 `--role steward`）SHALL 以 `merge`
类 admit，且派发前预检 SHALL 用同一天花板（`budgetCeilingFor`），不得在预检处
用 `maxLive` 把 merge 卡挡住。`tide budget status --json` SHALL 输出 `live`、
`liveByClass`、`emergencyHeadroom`，拒绝记录 SHALL 带 `slotClass`；`db` 字段
SHALL 是台账真实后端（PG 模式为 `pg:<dsn>`，不是被忽略的 sqlite 路径）。

#### Scenario: merge 卡不被预检饿死
- **WHEN** live 已达 maxLive，一张 steward merge 占位卡进入派发预检
- **THEN** 预检放行并走到 admit，admit 以 merge 类成功

#### Scenario: 读面能读出谁在透支
- **WHEN** 池中有 1 个 merge 会话超过 maxLive
- **THEN** `tide budget status --json` 的 `liveByClass.merge === 1`、`emergencyHeadroom` 比纯 normal 时少 1
