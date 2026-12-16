# tide-drive-plan Specification

## Purpose
TBD - created by archiving change add-drive-plan-visible-deferred. Update Purpose after archive.

## Requirements

### Requirement: 计划读面必须点名被容量切掉的候选（deferred）

`tide drive` 的计划 JSON SHALL 在顶层输出 `deferred` 数组，逐条列出 `filtered`（可派发且非 in-flight）中未进入 `planned` 的候选，字段 `{changeId, mode, reason}`；`reason` 取 `no free slot`（候选数 > free）或 `round limit`（候选数 ≤ free 但 `--limit` 截断）。被切候选 MUST NOT 静默消失：每个进入本轮候选集的 change 要么进 `planned`，要么进 `deferred`，要么在 `skipped`（含 heldBack）中带理由。

#### Scenario: free=0 时全部候选进 deferred

- **WHEN** 某轮 `filtered` 有 3 个候选、`free=0`、`limit=10`
- **THEN** `planned` 为空数组
- **AND** `deferred` 长度为 3，每条 `reason="no free slot"`
- **AND** 这 3 个 changeId 不出现在 `skipped` 中

#### Scenario: 槽位足够时 deferred 为空（负向对照）

- **WHEN** `filtered` 有 1 个候选、`free=5`、`limit=10`
- **THEN** `planned` 长度为 1
- **AND** `deferred` 是空数组（键仍存在）

#### Scenario: --limit 截断给出 round limit 理由

- **WHEN** `filtered` 有 2 个候选、`free=5`、`limit=1`
- **THEN** `planned` 长度为 1
- **AND** `deferred` 长度为 1 且 `reason="round limit"`

#### Scenario: in-flight 候选仍走 skipped 而非 deferred

- **WHEN** 某候选 change 已有存活 runner（inFlight=true）
- **THEN** 该 change 只出现在 `skipped` 的 `in flight (runner alive or card running)` 条目
- **AND** 它不出现在 `deferred`

### Requirement: ci-only 待判卡必须有独立 skip 理由

当某个 change 在 pool 态过滤后只剩 ci-only 卡（latest gate `missing=["ci"]`）而没有其它非 merge 工作时，`planRound` SHALL 输出 `reason` 以 `ci-only pending (` 开头的 skip 条目，形如 `ci-only pending (2 card(s), oldest 8.3h)`；无 gate 写入时刻时省略 `oldest` 段，退化为 `ci-only pending (2 card(s))`；仅当不存在 ci-only 卡时才允许使用既有 `no non-merge work pending (steward/CI owns the rest)`。理由由 `ciOnlySkipReason` 单一格式器产出，`add-ci-only-aging` 只在其上追加超龄标记，不改前缀。

#### Scenario: 只剩 ci-only 时理由独立

- **WHEN** 某 change 的 2 张 ready 卡 latest gate 均为 `missing=["ci"]`，且无其它非 merge 活卡
- **THEN** 该 change 的 skip `reason` 匹配 `^ci-only pending \(2 card\(s\)`
- **AND** `reason` 不等于 `no non-merge work pending (steward/CI owns the rest)`

#### Scenario: 无 gate 时刻时理由退化为不带 oldest（负向对照）

- **WHEN** 某 change 只剩 3 张 ci-only 卡，且 `latestGateOf` 未返回 gate 写入时刻（HEAD `dacb8439` 的现状：该函数只返回 `{verdict, missing}`）
- **THEN** skip `reason` 等于 `ci-only pending (3 card(s))`
- **AND** `reason` 不含 `oldest` 字样，也不含 `undefined` / `NaN`
- **AND** 该 reason 仍不被折叠回 merge 兜底理由

#### Scenario: 只剩 merge 占位时保留兜底理由（负向对照）

- **WHEN** 某 change 只有 `--merge` 卡 ready，无 ci-only 卡
- **THEN** skip `reason` 仍为 `no non-merge work pending (steward/CI owns the rest)`

#### Scenario: 有可跑 implement 卡时不得整体跳过

- **WHEN** 某 change 有 1 张 ready implement 卡 + 1 张 ci-only 卡
- **THEN** 该 change 进入 `planned`（mode=pool）
- **AND** 不产生 ci-only skip 条目
