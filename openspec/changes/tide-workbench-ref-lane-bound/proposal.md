---
story: us-tide-dispatch-resilience
---

# Proposal: tide-workbench-ref-lane-bound

## Why（2026-12-18 实锤）

`dispatchTask` 把 `workbenchRef: task.repo` 写进 `task_claims`；当多个 lane 用
`--repo <paas-tide 根>` + `--cwd <各自 worktree>` 派发时，所有卡都声称占用同一个
workbench。`task_claims` 的 `uniq_task_claims_active_workbench` 只允许一个 active claim
持有该 workbench，于是 `bl-land-fleet-workspace-shared-agent-declaration` 占住根路径后，
watchdog 4.2 / logto / crawl 等卡连续 `stage=claim` 失败，收集侧却记成
`ledger_contended`——把「lane 工作树没被当成独立 workbench」误诊成「SQLite 写锁打架」，
本夜浪费多轮重派与清波。

用户 goal「反过来优化 tide」：这是派发可靠性的真实缺陷，且已有蓝图故事
`us-tide-dispatch-resilience`（每种失败有具名退路、lane 不因单点失败空转）。

## What Changes

1. `dispatchTask` 的 `workbenchRef` 用实际执行目录（lane worktree/cwd），不是
   `task.repo` 这个仓库根；同一仓的多 lane 从此可并行领卡。
2. claim 阶段的 `workbench_busy` / `busy` / `not_offered` / `assigned_elsewhere` /
   `cluster_conflict` 透传真实 code 与 holder，不折叠成 `ledger_contended`；
   只有真正 `LEDGER_LOCK_TIMEOUT` / `SQLITE_BUSY` 才记 contention。
3. 回归测试钉住两件事：同一 repo 根、不同 cwd 的两张卡能同时 claim；根 workbench
   被占时另一 cwd 的卡仍可 claim，且失败事件点名真实 code/holder。

## Capabilities

### Modified Capabilities
- `tide-dispatch`: claim 的 workbench 身份与失败归因语义改变。

## Impact

- `server/tide-dispatch.js`（dispatchTask 调用 claimTask 的参数）
- `scripts/tide-run-backlog.mjs`（claim 失败分类 / 事件名）
- `lib/wave-ledger.js`（如需补 workbench 冲突的具名 code）
- 测试：`scripts/test-tide-offer-claim-window.mjs` 或同族单测
- 既有 lane 的运行方式不变；`--repo` 与 `--cwd` 同指一棵 worktree 的调用继续有效。

## 判据（真数据上可红）

- 负例：先让一张卡 active claim 占住 repo 根，再让另一张不同 cwd 的卡 claim——修复前
  必红（workbench_busy），修复后两张 active claim 并存。
- 负例：claim 返回 `not_offered` / `workbench_busy` 时事件名不得是 `task.ledger_contended`。
