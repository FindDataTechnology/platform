# tide-deadline-sample-fixture-guard delta

## ADDED Requirements

### Requirement: 动态死线采样与反馈读面必须排除测试夹具行

`scripts/tide-run-backlog.mjs` 的 `deadlineSamplesOf()` 与 `deadlineFeedbackOf()` 在取「最近 N 张同类卡」时，
MUST 排除测试夹具波的行：`wave_id IS NULL OR wave_id NOT LIKE 'wave-%'`（真实波 wave_id 形如 `backlog-…`，
夹具波形如 `wave-1797737067859-…` / `wave-probe-merge` / `wave-3-…`）。

#### Scenario: 夹具行不得把 p75 压塌

- **WHEN** 台账里同时存在 `wave-%` 夹具 done implement 行（wall 8–250ms）与 `backlog-…` 真实行（wall≈600000ms）
- **THEN** `deadlineSamplesOf({kind:'implement'})` 只返回真实行样本，p75 ≥ MIN_MS（300000ms）
- **AND** 夹具行不占用 `LIMIT 40` 的名额（先过滤再排行）

#### Scenario: 反馈计数不吃夹具行

- **WHEN** 最近 20 张 `kind=implement` 行里混有 `wave-%` 夹具行
- **THEN** `deadlineFeedbackOf` 的 `timeouts/smooth` 只由非夹具行决定

### Requirement: 回归测试可红可绿

`scripts/test-deadline-sample-fixture-guard.mjs` MUST 用临时 SQLite 台账构造「10 张夹具行 + 8 张真实行」的样本集，
断言 `deadlineSamplesOf` 的 p75 ≥ 300000 且 `deadlineFeedbackOf` 不吃夹具行（改前红、改后绿）。

#### Scenario: 改前必红

- **WHEN** 用未过滤夹具行的 `deadlineSamplesOf` 跑该测试
- **THEN** p75 ≤ 250ms，断言失败（红）

#### Scenario: 改后绿

- **WHEN** 加上 `wave-%` 过滤后跑 `node --test scripts/test-deadline-sample-fixture-guard.mjs`
- **THEN** 全部断言通过（绿）；`node --check scripts/tide-run-backlog.mjs` rc=0