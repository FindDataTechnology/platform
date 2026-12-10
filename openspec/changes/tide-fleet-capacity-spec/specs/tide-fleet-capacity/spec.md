# Spec Delta

## Purpose

tide 的三个并行度参数（fleet lane 并行、wave capacity、session budget maxChildrenPerSession）SHALL 显性化对齐契约：默认值同值、改一项必须同步改其余、CI 校验防漂移。

## ADDED Requirements

### Requirement: 三要素默认值同值且对齐

- `--limit` 的默认值（wave capacity） SHALL 等于 `sessionBudgetLimits().maxChildrenPerSession`（默认 4）
- wave 创建时的 `capacity` 字段 SHALL 取自 `--limit`，不得硬编码
- fleet lane 数（`--fleet` 可开的并行道）不受上述两者限制，但总并行度受 session budget `maxLive`（默认 7）约束：同时 live 的 fleet lane 数不得超过 `maxLive`

#### Scenario: 并行度从 4 改 8
- **WHEN** 维护者将 `--limit` 默认改为 8，同时将 `TIDE_SESSION_MAX_CHILDREN=8` env 写入部署
- **THEN** `tide --help` 显示默认 8，`sessionBudgetLimits().maxChildrenPerSession` 返回 8，CI 校验通过

#### Scenario: 只改一面导致漂移
- **WHEN** 维护者只改 `--limit` 默认为 8，未同步 `TIDE_SESSION_MAX_CHILDREN`
- **THEN** CI 校验失败（校验脚本比较两值），阻止合并

### Requirement: CI 校验防漂移

CI（或 `fd-build-channel`）SHALL 包含一条校验：`--limit` 默认值（tide.mjs 或 tide-run-backlog.mjs 的参数解析默认）== `sessionBudgetLimits().maxChildrenPerSession`。不一致即红。

#### Scenario: 漂移被拦截
- **WHEN** 某 PR 只改了 tide.mjs 的 `--limit` 默认值
- **THEN** CI 红，提示「wave capacity 与 session budget maxChildrenPerSession 不一致，需同步 TIDE_SESSION_MAX_CHILDREN」

### Requirement: 技能面同步

tide-dispatch 与 tide-status 技能 SHALL 补「并行度三要素对齐」段：默认值、env 覆盖名、改一项必须同步改其余。

#### Scenario: 维护者照技能文档改并行度
- **WHEN** 阅读技能文档并按步骤修改三处（flag 默认、env、wave 创建）
- **THEN** CI 校验通过，无隐性漂移