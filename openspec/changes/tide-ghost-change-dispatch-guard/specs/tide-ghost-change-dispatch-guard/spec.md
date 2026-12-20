# tide-ghost-change-dispatch-guard delta

## ADDED Requirements

### Requirement: 幽灵 change 不入派发计划

台账里存在 `ready/queued/offered/blocked` 行、但任何 openspec 根（本仓与卫星仓，含 archive）
都找不到该 change 目录的 change（幽灵 change），`tide drive` SHALL 不把它排进 launch /
pull-plan，并留具名 skip 行（`ghost_change_no_dir`）。目录存在的 change MUST 照常入计划。

#### Scenario: 台账有行、目录全无 → 不派

- **WHEN** 台账有一条 queued 卡 `change_id=ghost-x`，openspec 根下无 `ghost-x` 且 archive 也无
- **THEN** drive 的 pull-plan / launch 不含 `ghost-x`，skip 行具名 `ghost_change_no_dir`

#### Scenario: 目录存在照常派

- **WHEN** 台账有 queued 卡且 `openspec/changes/<id>` 存在
- **THEN** 该 change 照常进 pull-plan（幽灵守卫不得误杀真 change）

### Requirement: run-backlog 拒绝无目录的 legacy 派发

`tide-run-backlog` 遇到 change 目录缺失 SHALL 具名拒绝（退出码非 0，错误码
`change_dir_missing`），MUST NOT 打印「⚠ change dir missing」后仍创建 3 卡 legacy 占位
backlog 并开跑。

#### Scenario: 目录缺失即拒绝

- **WHEN** `tide-run-backlog --changes ghost-x` 且 change 目录不存在
- **THEN** 非 0 退出、报 `change_dir_missing`、台账无新增波次/卡

### Requirement: 测试不得写生产台账

`scripts/test-tide-stories.mjs` SHALL 不再默认写 `~/.facet/tide.db`（未设 `TIDE_DB` 时用
临时副本或具名拒绝）；它插入的合成卡（`bl-probe-lifecycle-*`）MUST 在 finally 里删除，
任何失败路径不得在真实台账留下 queued/ready 行。

#### Scenario: 无 TIDE_DB 不碰生产台账

- **WHEN** 不带 `TIDE_DB` 跑 `scripts/test-tide-stories.mjs`
- **THEN** `~/.facet/tide.db` 的 mtime/行数不变

#### Scenario: 中途失败不留合成卡

- **WHEN** A1 用例在 cancel/requeue 中途抛错
- **THEN** 合成卡 `bl-probe-lifecycle-*` 仍被清掉（真实台账无残留 queued/ready 行）