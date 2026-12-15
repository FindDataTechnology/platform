---
stories: [us-tide-implement-gate-not-ticks]
---

## Stories

- us-tide-implement-gate-not-ticks

# Proposal: tide-deliverable-must-be-reachable

## Why（2026-12-14 01:20，a2 查证、我复核）

`tide-card-flow-pipeline` 3.4 的 settle 记录是 `converged / deliverable_observed
（round 1）`，但它 acceptance 点名的三个文件（`lib/segment-worker.js`、
`lib/segment-worker.test.js`、`scripts/test-flow-policy-rollback.mjs`）在 main /
integrate/tide / 所有 lane 分支 / 当前 worktree **全部不存在**。

形态：worker 在**临时** worktree 写了文件 → 收敛探针只数「有脏文件」→ 判
deliverable_observed；collector 没把它们收进任何持久 ref；临时树被回收后交付
蒸发。卡于是带着「已交付」的假象回到 ready，acceptance 真欠，每 7-8 分钟一轮
merge_admission 重试，永不过。

## What Changes

收敛探针（`deliverable_observed` 的判定处）在判「有交付」时必须同时核：
1. 交付文件所在目录/提交在**某个可达 ref** 上（lane 分支 HEAD 或集成线可见的
   commit），或
2. 交付提交本身 `git cat-file -e <ref>:<path>` 至少一个 ref 命中。
只数 dirty 文件数不构成「已交付」——那是「本地磁盘上有东西」，不是「交付存在」。

## 判据

- 负例：worker 只写临时树、未提交到 lane 分支 → 探针 MUST NOT 判 deliverable_observed
  （记为 `deliverable_unreachable` 并点名哪些文件在任何 ref 上都找不到）。
- 正例：正常 worker 提交进 lane 分支 → 探针照旧判 observed。
- 不得改变「有提交但白名单外」等既有判定。
