# Design — tide-workbench-ref-lane-bound

## Context

`dispatchTask` 把 `workbenchRef: task.repo` 交给 `claimTask`；`task_claims` 的
`uniq_task_claims_active_workbench` 以 workbench_ref 做唯一约束。多 lane 共用仓库根时，
第一个占住根的 claim 挡住其余全部卡，调用侧又把 `workbench_busy` 折叠成
`ledger_contended`，排障被带偏。

## Goals / Non-Goals

**Goals:**
- 让同仓多 worktree lane 的 claim 互不干扰。
- 让 claim 失败按真实 code 具名，区分 workbench 冲突与真正写锁竞争。
- 用负例自证两件事，避免绿测试只覆盖旧形态。

**Non-Goals:**
- 不改 `uniq_task_claims_active_workbench` 的唯一约束（同一执行树仍只能一张卡）。
- 不改 `tide-offer-claim-window` 的 offer 最小龄期与 stale 回收语义。
- 不改 lane 的 `--repo` / `--cwd` 用户接口。

## Decisions

1. `dispatchTask` 调用 `claimTask` 时 `workbenchRef` 取 `cwd`（执行 worktree），不是
   `task.repo`；`workbenchHolder` 仍取 agent。理由：唯一约束保护的是「同一执行树不被
   两张卡同时写」，不是「同一 git 仓只跑一张卡」。
2. claim 失败分类在 `tide-run-backlog` 的收集侧读真实 `outcome.code` / `constraint`：
   `workbench_busy` / `busy` / `not_offered` / `assigned_elsewhere` / `cluster_conflict`
   各自写具名事件；`LEDGER_LOCK_TIMEOUT` 与 `SQLITE_BUSY` 才落 `task.ledger_contended`。
3. 回归用真实 `task_claims` 形状的注测 + 现有测试文件扩充，不写只断言字符串的空壳测试。

## Risks / Trade-offs

- 若某调用方把 `cwd` 省略，workbenchRef 会退化；此时仍应回退到 `task.repo` 但记录
  退化事件，避免静默失去隔离。
- 旧 active claim 的 workbench_ref 仍可能是根路径；本 change 不改历史行，靠 lease 过期回收。
