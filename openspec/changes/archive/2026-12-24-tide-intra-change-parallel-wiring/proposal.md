---
stories: [us-tide-intra-change-parallel]
lane: deep
---

# Proposal: tide-intra-change-parallel-wiring

## Stories

- us-tide-intra-change-parallel：同 change 多张白名单不相交卡在真实调度入口并行，相交串行、达上限 3 拒领；卡 done 即小步合入 drive/<change>。

## Why（2026-12-24，P2 上线补尾）

`tide-intra-change-parallel` 已合入归档，但真实调度链仍是 change 级互斥：
`scripts/tide-drive.mjs` 的 `runningChanges → inFlight(changeId) → heldBack`、
`scripts/tide-slot-worker.mjs` 的 `inFlight(changeId)`（经 `scripts/lib/pull-plan.mjs::claimableEntry` 跳过）、
以及 `scripts/tide-run-backlog.mjs` 的 `for (const task of toDispatch) { await dispatchTask(...) }` 串行派卡。
结果线上 `intra_change_concurrency` 仍为 1、`intra_change_parallel_share=0`：同 change 不相交卡在真实选卡面不可达。

## What Changes

1. **调度链去掉 change 级 in-flight 守卫**：在 `tide-drive.mjs`、`tide-slot-worker.mjs`、`pull-plan.mjs` 任一等价路径上实现「同 change 白名单不相交卡可并行」：可同 change 多槽、可按卡选卡、或同 lane 并发派卡；同时保持策略上限 `batch.maxConcurrentCardsPerChange`（默认 3）与 `conflictPolicy=serialize`。
2. **run-backlog 真并发派卡**：同 change 的多张已 admitted 不相交卡不再顺序 `await` 阻塞，必须存在真正重叠的执行；白名单相交/达上限仍留 offered。
3. **回归测试**：走真实入口而非只直调 `claimTask`：槽位选卡层不再因同 change 有 running 卡就整 change 跳过；派发层证明两卡重叠执行；旧实现下正例红。更新 `scripts/test-tide-drive.mjs` 中旧守卫断言。

## 判据

- A1：同 change 两张白名单不相交卡在真实调度入口可并行（并发 > 1），相交串行、达上限 3 拒领。
- A3：卡 done 即小步合入 `drive/<change>` 语义保持不变。