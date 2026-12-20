# tide-work-pool Specification

## Purpose
TBD - created by archiving change add-tide-work-pool-ordering. Update Purpose after archive.

## Requirements

### Requirement: `tide pool` 是跨波次的唯一待办读面

`tide pool` SHALL 从 `task_ledger` 读出**全部波次**的非终态卡
（`queued|ready|offered|leased|running|blocked`，可用 `--status` 收窄），并按统一排序键给每行一个
从 1 开始**连续无洞**的 `rank`。MUST NOT 要求调用者先指定波次；MUST NOT 读 `task-engine` 的队列
（那是另一套子系统）。命令 MUST 同时提供 `--json` 与人读两种输出，人读行 MUST 打印
`rank`、`taskId`、`changeId`、`status`、`waitingReason` 与「前面 N 张」。

#### Scenario: 两张波次三张卡，一条命令看全

- **WHEN** 台账里两个不同波次、三个不同 change 各有一张非终态卡（queued/ready/offered），运行 `tide pool --json`
- **THEN** `rows[]` 同时包含三张卡，`rank` 为 `1,2,3` 连续；`--status queued` 只留 queued 那张

#### Scenario: 单波次读面不是同一件事（负向对照）

- **WHEN** 对同一台账逐波次运行 `tide list --wave <id>`
- **THEN** 任何一次调用都不可能同时给出三张卡，证明 `tide pool` 不是 `list` 的换皮

#### Scenario: 读面零副作用

- **WHEN** 连续两次 `tide pool --json`
- **THEN** `task_ledger` 与 `wave_ledger` 行数不变，`task_events` 行数不变

### Requirement: 排序键与 `modeRank` 必须与 `tide drive` 同源

`tide pool` 的排序键 SHALL 为 `(modeRank ASC, priority DESC, createdAt ASC, taskId ASC)`。
`modeRank` MUST 取自 `scripts/tide-drive.mjs` 同一张 `MODE_RANK`（提到共享模块导出，drive 改为 import），
change 的 mode MUST 由同一个 `planRound` 判出；判不出 mode 的 change MUST 落与 drive 相同的回退值 `9`。
`slots` 块里的 `freeToPool` MUST 与 drive 的 ceiling 用同一个函数计算。

#### Scenario: rework 永远排在 pool 之前

- **WHEN** 夹具里一个 change 被判为 `rework`（有 blocked 的 review 卡）、另一个被判为 `pool`，两者各有一张可跑卡
- **THEN** `tide pool --json` 里 rework 的行 `modeRank` 更小、`rank` 更靠前

#### Scenario: 改表两处同时翻转（证明不是两份实现）

- **WHEN** 测试注入一张反序的 `MODE_RANK` 表（仅测试内），再分别跑 `tide pool --json` 与 `tide drive --dry-run`
- **THEN** 两者的先后顺序**同时**翻转；若只有一处翻转，该断言失败

### Requirement: 优先级由操作者与计划两条路表达

`tide pool prioritize <taskId> <n>` SHALL 写 `task_ledger.priority` 并追加一条
`kind=task.priority` 的 `task_events`，`detail` MUST 含 `from` 与 `to`（人读可判前后）。
`tasks.yaml` 的卡 MAY 声明 `priority`；声明值 MUST 落到台账，未声明 MUST 为 `0`
（与改动前逐字节相同）。两条路的合法域相同：`Number.isInteger(n) && n >= 0`。

#### Scenario: 提权让 rank 前移并留痕

- **WHEN** 对同 change 内一张 `priority=0` 的卡运行 `tide pool prioritize <id> 9`
- **THEN** 该卡在 `tide pool --json` 的 `rank` 小于同 change 内未被提权的同状态卡；
  `tide events <id>` 读到 `kind=task.priority` 且 `from=0,to=9`

#### Scenario: 计划声明的 priority 落账

- **WHEN** 一个 tasks.yaml 卡声明 `priority: 7`、同 change 另一张不声明，派发后读台账
- **THEN** 前者 `task_ledger.priority=7`，后者 `0`

### Requirement: 非法 priority 在计划校验阶段拒绝，台账零新增

计划里 `priority` 为负数、非整数、或非数值时，派发 MUST 在计划校验阶段以 `rc=2` 拒绝，
stderr MUST 同时点名 `task id` 与 `priority` 字段，`task_ledger` MUST 零新增。
MUST NOT 静默截断、取绝对值或退回 0。

#### Scenario: 负数被点名拒绝

- **WHEN** 夹具计划里某卡 `priority: -3`，运行 `tide dispatch --dry-run`
- **THEN** `rc=2`，stderr 含该 task id 与 `priority`，`task_ledger` 行数不变

#### Scenario: 小数同样被拒

- **WHEN** 同一夹具改为 `priority: 3.5`
- **THEN** 同样 `rc=2`；负向对照：改成 `priority: 3` 后同一命令不再 rc=2

### Requirement: 等待原因落在卡自己身上，且位置可读

`task_ledger` SHALL 携带 `waiting_reason` 与 `waiting_since` 两列（additive ALTER，默认 NULL）。
`admitSession` 拒绝 MUST 在同一事务内给该卡写 `waiting_reason='waiting-slot'`；
`offerTask` 的 needs 闸未过 MUST 写 `needs-pending`；`claimTask` 成功 MUST 清空两列。
`tide pool` 的行 MUST 给出 `waitingReason`、`blocker`（含 `reason`/`live`/`openedInWindow`，可直接读、
不需要操作者再查 `session_budget_refusals` 原表）、`dispatchableNow` 与 `waitingSince`；顶层 MUST 给出
`slots = {live, maxLive, reserved, freeToPool}`。`dispatchableNow` MUST 现算，MUST NOT 直接回读盖章值。

#### Scenario: 预算拒绝后原因在卡上

- **WHEN** 夹具让 `admitSession` 以 `max-live-sessions` 拒绝一张 offered 卡，再跑 `tide pool --json`
- **THEN** 该卡 `waitingReason='waiting-slot'`、`blocker.reason='max-live-sessions'`，
  `blocker.live` 与 `sessionBudgetStatus().live` 相等；人读行打印「前面 N 张」

#### Scenario: 没有拒绝记录的卡不猜原因

- **WHEN** 一张从未被预算拒绝、也没被挂起的 queued 卡
- **THEN** `waitingReason` 为 `null`（不推断、不填 `unknown` 之外的猜测值）

#### Scenario: 槽位块与 drive 同数

- **WHEN** 同一环境变量下分别读 `tide pool --json` 的 `slots.freeToPool` 与 `tide drive --dry-run` 的 `free`
- **THEN** 两个数字相等

### Requirement: `hold` / `release` 复用 `queued`，不新增任务状态

`tide pool hold <taskId> --reason "…"` SHALL 写 `waiting_reason='holding'` 并追加 `kind=task.hold`
事件（`detail` 含原样 reason），MUST NOT 改变 `task_ledger.status`，MUST NOT 写 transition 事件。
`offerTask` 对持有中的卡 MUST 返回 `{ok:false, code:'TASK_HELD'}`，且 MUST NOT 抛
`TASK_ILLEGAL_TRANSITION`。`tide pool release <taskId>` SHALL 清空两个等待列并追加 `kind=task.release`；
对未持有的卡 MUST 幂等成功。`hold` MUST 拒绝终态卡（`done|failed|cancelled`）。

#### Scenario: 挂起后派不出去，状态仍是 queued

- **WHEN** 对一张 queued 卡 `tide pool hold <id> --reason "等主人拍板"`，然后 `tide pool --json`
- **THEN** 该行 `waitingReason='holding'`、`dispatchableNow=false`、带原样 reason；
  `task_ledger.status` 仍为 `queued`，且 `task_events` 里没有该卡的 `task.transition` 新增行

#### Scenario: offerTask 以 TASK_HELD 拒绝

- **WHEN** 直接调用 `offerTask(<持有中的 taskId>)`
- **THEN** 返回 `ok=false, code='TASK_HELD'`，卡状态不变，`listTaskOffers` 不含该卡

#### Scenario: release 后可再 offer

- **WHEN** `tide pool release <id>` 后再调 `offerTask(<id>)`
- **THEN** `ok=true`，卡进 `offered`；再对同一张卡 `release` 一次仍 `ok=true`（幂等）
