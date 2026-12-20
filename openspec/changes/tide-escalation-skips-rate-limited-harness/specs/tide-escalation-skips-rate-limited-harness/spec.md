# tide-escalation-skips-rate-limited-harness delta

## ADDED Requirements

### Requirement: 换人目标跳过限流冷却中的 harness

换人阶梯的纯函数 `nextHarness` / `escalationTarget`（`lib/harness-ladder.js`）SHALL 接受
`skip: string[]`（不可用 harness 名单）：返回阶梯里 `current` 之后第一个不在 skip 里的 harness；
没有可跳的（全部在 skip 或已到阶梯末尾）MUST 返回 null（不 wrap）。
`resolveCardHarness` / `escalationFor` SHALL 接受调用方注入的 `unavailableHarnesses`：目标全被
跳过时 MUST 返回 `escalation=null` 且卡留在 base harness（不把卡交给限流中的 harness）；
无 429 冷却证据时行为与现状逐值一致。

#### Scenario: A1 claude 空转两轮且 doubao 正 429 → 留在 claude，不换人

- **WHEN** 卡声明 claude、连续 2 轮 `task.convergence{reason: "opening_only_no_deliverable"}`，且台账近
  10 分钟内有一条 doubao 的 `task.settled{evidenceRef.error 含 "710022004"}`（毒化夹具，临时 SQLite）
- **THEN** `resolveCardHarness` 返回 `harness="claude"`、`escalation === null`（不写
  `task.harness_escalated`）；重派后卡跑 claude，不再因换人撞 429 落 failed

#### Scenario: A2 无 429 冷却证据 → 换人照旧（回归）

- **WHEN** 同一夹具去掉 doubao 的 429 settle 证据，或把它挪到 10 分钟窗口之外
- **THEN** 换人照旧：`to="doubao"`，返回 `harness="doubao"`（与现状逐值一致）

### Requirement: 多档阶梯按 skip 跳档、无人可换返回 null

`nextHarness(current, ladder, { skip })` SHALL 沿阶梯向后找第一个不在 skip 中的 harness；一个都没有
或已到末尾时 MUST 返回 null，不 wrap 回阶梯头。

#### Scenario: A3 三档阶梯跳过限流档

- **WHEN** 阶梯 `priority=["claude","doubao","qwen"]`、`skip=["doubao"]`、`current="claude"`
- **THEN** `escalationTarget` 返回 `"qwen"`；`skip` 覆盖全部候选时返回 `null`