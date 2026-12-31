# tide-merge-queue-preview-ci Specification

## Purpose
P0 实测（docs/tide-change-batch-design.md §1、§8）： ci_collateral_wait_hours = **358.1h** 已结束 + **117.4h** 在等（≈475 slot·h，占 18 槽×168h 的 15.7%）——main 快照 CI 一红，所有等 CI 的 merge 卡一起冻结（gate_missing_ci_only → skip_ci_pending）。 landing_wait_p90_min = **1725.4min**（≈28.8h）。 merge_backlog_hours = **462.9h / 47 张**；

## Requirements

### Requirement: 合并预览快照判绿才原子落 main

change 进入 landing 后 SHALL 由合并队列把交付 rebase 到 main 生成 per-change 预览快照，
只跑该批 CI 与契约 gate。全绿时 MUST 以一次原子 merge/squash commit 落 main（提交信息带
changeId）；预览红或超时 MUST 只退该批（按 `mergeQueue.maxAttemptsBeforeBlocked` 重试后标
blocked 并写具名事件），MUST NOT 冻结其它批。

#### Scenario: 预览绿原子落 main（正例）
- **WHEN** 两批 change 进队列，第一批预览 CI 全绿
- **THEN** 第一批原子落 main 且 commit 信息带 changeId，第二批继续处理

#### Scenario: 预览红只退该批（负例）
- **WHEN** 一批预览 CI 红
- **THEN** 该批退回/blocked 并具名留痕，另一批仍可绿落 main

### Requirement: main 红只 fix-forward，不连坐其它批

`tide-ci-reader` SHALL 只在 main 快照红时按既有规则立 `fix-ci-*`（fix-forward），
MUST NOT 把 main 红传播成其它 change 的 merge 卡 `skip_ci_pending` 等待；
`pinGreenBaseline` 开启时判官基线取最近绿快照。

#### Scenario: main 红不连坐（负例）
- **WHEN** main 快照 CI 红且存在等待中的 merge 卡
- **THEN** ci-reader 只报 main 事故并立 fix-ci，merge 卡不进入 `skip_ci_pending` 等待

### Requirement: mergeQueue 策略接入并达标

合并队列 SHALL 读取 `lib/tide-policy.js` 的 `mergeQueue` 配置（`trainBatchSize=3`、
`previewTimeoutMin=30`、`pinGreenBaseline=true`、`maxAttemptsBeforeBlocked=2`）。灰度达标：
`ci_collateral_wait_hours → 0`、`landing_wait_p90_min < 60`、`merge_backlog_hours → 0`。

#### Scenario: 预览超时按策略 blocked（负例）
- **WHEN** 预览快照在 `previewTimeoutMin` 内未出结论且重试达 `maxAttemptsBeforeBlocked`
- **THEN** 该批标 blocked，事件具名，其它批不受影响
