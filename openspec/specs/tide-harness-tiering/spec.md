# tide-harness-tiering Specification

## Purpose
TBD - created by archiving change add-harness-tiering. Update Purpose after archive.

## Requirements

### Requirement: 卡级 harness 按体量分层且声明优先

dispatch 为每张计划卡决定 harness 时 SHALL 使用纯函数
`tierHarnessForCard({ acceptance, files, declared })`：`declared` 非空 SHALL 原样返回
（`via="declared"`，无论体量）；否则 `acceptance.length >= 3` 或 `files.length >= 4`
返回 `harness="claude"`，其余返回 `harness="doubao"`（`via="tiered"`）。
该函数 MUST NOT 执行 IO 或读进程状态，可被 `node --test` 零副作用覆盖。

#### Scenario: 声明永远优先（小卡声明 claude）
- **WHEN** 卡声明 `harness: claude` 且 `acceptance` 1 条、`files` 1 个
- **THEN** 返回 `{harness: "claude", via: "declared"}`

#### Scenario: 声明永远优先（大卡声明 doubao）
- **WHEN** 卡声明 `harness: doubao` 且 `acceptance` 5 条、`files` 6 个
- **THEN** 返回 `{harness: "doubao", via: "declared"}`

#### Scenario: 未声明大卡进 claude
- **WHEN** 卡未声明 harness，`acceptance` 3 条（或 `files` 4 个）
- **THEN** 返回 `{harness: "claude", via: "tiered"}`

#### Scenario: 未声明小卡留 doubao（负向对照）
- **WHEN** 卡未声明 harness，`acceptance` 2 条且 `files` 3 个
- **THEN** 返回 `{harness: "doubao", via: "tiered"}`

#### Scenario: 空卡兜底
- **WHEN** 卡无声明且 `acceptance` 与 `files` 均为空数组
- **THEN** 返回 `{harness: "doubao", via: "tiered"}`

### Requirement: 预算归因与回合死线跟随卡生效 harness

`scripts/tide-run-backlog.mjs` 的 session 预算准入与回合死线 SHALL 使用该卡
`tierHarnessForCard` 的生效结果：`admitSession` 的 `agent` SHALL 为该 harness，
`turnDeadlineMs` 未显式指定时 fallback SHALL 按该 harness 取值
（claude 40 分钟、doubao 20 分钟）；MUST NOT 对未声明卡继续用 run 级 harness 记账。
已声明卡的行为 MUST NOT 改变。

#### Scenario: 分层卡的预算记到生效 harness
- **WHEN** 一张未声明大卡（tier 判 claude）进入准入
- **THEN** `session_budget` 新行的 `agent` 为 `claude`，死线 fallback 为 40 分钟

#### Scenario: 声明卡行为零变化
- **WHEN** 一张声明 `harness: doubao` 的卡进入准入
- **THEN** `session_budget.agent` 为 `doubao`，死线 fallback 为 20 分钟

### Requirement: drive 日志逐卡展示 tier 决策

`tide drive` 的每轮 planned 输出 SHALL 为每张计划卡追加一行（或行尾字段）
`harness=<harness>(<via>)`，`via ∈ {declared, tiered}`。该输出 MUST 为纯日志，
MUST NOT 改变派发决策、准入顺序或退出码。

#### Scenario: 日志可见 tier 与来源
- **WHEN** 一轮 planned 含一张 tiered claude 卡与一张 declared doubao 卡
- **THEN** 输出分别含 `harness=claude(tiered)` 与 `harness=doubao(declared)`
