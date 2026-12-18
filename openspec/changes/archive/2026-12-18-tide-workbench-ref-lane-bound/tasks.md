# Tasks — tide-workbench-ref-lane-bound

## 1. 实施

- [x] 1.1 `dispatchTask` 的 workbenchRef 取执行 worktree/cwd，保留 repo 回退但具名；补真实 claim 形状的单测（两 cwd 并存、根占用不挡 lane）。
  验证：`node --test scripts/test-tide-workbench-ref.mjs` → 7 pass / 0 fail（含真实台账两 cwd 并存、根占用不挡 lane、workbench_busy 红见证、无 cwd 退化事件具名）；红绿对照：把 `workbenchOf(...)` 退回旧 `workbenchRef ?? repo` 形状 → 3 条红、恢复即绿。
- [ ] 1.2 claim 失败按真实 code 具名落事件；`workbench_busy`/`busy`/`not_offered`/`assigned_elsewhere`/`cluster_conflict` 不再记 `ledger_contended`，只有真写锁超时才记；补负例。

## 2. 验收

- [ ] 2.1 验证岗跑回归测试与 strict validate，并核真实台账形状（同仓不同 worktree 可并行 claim）。
