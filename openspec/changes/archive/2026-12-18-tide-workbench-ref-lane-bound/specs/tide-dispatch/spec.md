# tide-dispatch delta — tide-workbench-ref-lane-bound

## ADDED Requirements

### Requirement: 每张卡的 workbench 身份 MUST 是它的执行树

派发器写入 `task_claims.workbench_ref` 的值 MUST 是该卡实际运行的 worktree/cwd，
而不是仓库根路径。同一仓库里不同 lane 的卡 MUST 能同时持有 active claim。

#### Scenario: 两个工作树各领一张卡
- **GIVEN** 两张卡都绑定同一个 `task.repo`，但各自 `--cwd` 是不同的 worktree
- **WHEN** 两张卡先后 claim
- **THEN** 两条 active claim 的 `workbench_ref` 分别是各自 worktree，且 `workbench_busy` 不出现

#### Scenario: 根 workbench 被占不再挡住 lane
- **GIVEN** 一张遗留卡的 active claim 占住仓库根路径
- **WHEN** 一张新卡在独立 worktree 中 claim
- **THEN** 新卡成功 claimed，不因 `uniq_task_claims_active_workbench` 失败

### Requirement: claim 失败 MUST 具名，不折叠成台账竞争

`stage=claim` 的失败 MUST 按 `claimTask` 的真实 code 记账：`not_offered` /
`assigned_elsewhere` / `workbench_busy` / `cluster_conflict` / `busy` 各自写具名事件；
只有写锁超时（`LEDGER_LOCK_TIMEOUT` / `SQLITE_BUSY`）才写 `task.ledger_contended`。

#### Scenario: workbench 冲突
- **WHEN** claimTask 返回 `workbench_busy` 及 holder
- **THEN** 台账事件名含 `workbench_busy` 且 detail 点名 holder，不写 `task.ledger_contended`

#### Scenario: 真写锁超时仍记竞争
- **WHEN** claimTask 连续因 `SQLITE_BUSY` 失败到退避耗尽
- **THEN** 卡记 `task.ledger_contended`，reason=`claim_backoff_exhausted`
