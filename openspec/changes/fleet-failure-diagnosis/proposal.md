# Proposal

## Why

生产实测（cell `1da519d4c1c0bf89`，29 天、14560 回合）显示舰队被害率 37.6%，而失败原因高度集中：

| 原因 | 次数 | 占比 |
|---|---|---|
| `budget`：所有候选模型都超日/月额度 | 2475 | 45% |
| `timeout`（含预算软停 480s/600s） | 1753 | 32% |
| `model_upstream`（503/502） | 1019 | 19% |
| 其它 | 237 | 4% |

系统已经把这些归好类（`error_kind`），也有了 `budgetPressure` 聚合，但**只有预算一类有出口**，且只有舰队级一行字。超时与上游故障在界面上仍只是一句"失败"。属主看到红色岗位卡时，拿不到「为什么」和「该动哪里」。

同时实测到一个可直接修复的浪费：`deepseek-v4.1-flash` 月额度已用 75.8%，`glm-5.3-flash` 只用 2.65%，而 206 个岗里只有 2 个声明了 `fallback_model`。也就是说这 2475 次失败里的大部分，本来可以由一个健康的备选模型接住。

## What Changes

- 新增**失败诊断**读面：对任一舰队/岗位的失败回合，按 `error_kind` 给出人读结论 + 一条可执行动作，覆盖 `budget` / `timeout` / `model_upstream` 三类（合计 96% 的失败）。
- 诊断结论 SHALL 由已落库的事实派生（`member_turn_events.error_kind/error`、`model_budget`、`fleet_members.model/fallback_model`），MUST NOT 新增存储或新判据。
- 每类诊断携带**可执行动作**，且动作 SHALL 指向既有写面（改模型/补 fallback/调超时），不新增权限路径。
- 驾驶舱：岗位卡的失败原因与执行时间线的失败行 SHALL 呈现诊断结论；舰队级呈现三类失败的分组计数。
- 不改变任何执行、计费或模型选择逻辑——本 change 只把已有事实投影成人能用的东西。

## Capabilities

### New Capabilities
- `fleet-failure-diagnosis`: 失败回合的人读诊断与可执行动作，及其派生口径。

### Modified Capabilities
- `agent-fleet-cockpit`: 岗位卡与执行时间线的失败呈现改为携带诊断结论（现状只显示 errorKind 原文）。

## Impact

- 读面：`server/routes/fleets-db.js` 已有 `listFleetTurnEvents` / `budgetPressure` / `model_budget`，新增一个纯派生诊断函数；`server/routes/fleets.js` 暴露读面。
- 前端：`web/src/pages/FleetsPage.tsx` 执行时间线与岗位卡；新增诊断文案的 5 语言 key。
- 零执行面改动；零新增表；零新增权限。
