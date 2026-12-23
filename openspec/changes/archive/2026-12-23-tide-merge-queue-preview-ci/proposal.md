---
stories: [us-tide-merge-queue-preview-ci]
lane: deep
---

# Proposal: tide-merge-queue-preview-ci

## Stories

- us-tide-merge-queue-preview-ci

## Why（2026-12-23，change 事务化 P3）

P0 实测（`docs/tide-change-batch-design.md` §1、§8）：

- `ci_collateral_wait_hours` = **358.1h** 已结束 + **117.4h** 在等（≈475 slot·h，占 18 槽×168h 的 15.7%）——main 快照 CI 一红，所有等 CI 的 merge 卡一起冻结（`gate_missing_ci_only` → `skip_ci_pending`）。
- `landing_wait_p90_min` = **1725.4min**（≈28.8h）。
- `merge_backlog_hours` = **462.9h / 47 张**；09:49 巡检 PG 仍有 40 张 queued + 9 张 ready 的 `--merge` 占位卡。

CI 应判「变更 × 基线」而不是「main 一红全员停摆」：每批 change 进 landing 时把交付
rebase 到 main 生成**合并预览快照**，只跑该批 CI + 契约 gate；绿 → 原子落 main（带 changeId），
红 → 只退该批、不冻结别批。`lib/tide-policy.js` 已有 `mergeQueue` 默认策略
（`mode=merge-train`、`trainBatchSize=3`、`previewTimeoutMin=30`、`pinGreenBaseline=true`、
`maxAttemptsBeforeBlocked=2`），P0 尚未接入调度。

## What Changes

1. **合并队列 + 每批合并预览（新 `scripts/tide-merge-queue.mjs`，接入 `lib/tide-policy.js` 的 mergeQueue 配置）**：
   change 的全部非 merge 卡与 review/verify 通过后进入 landing 队列；队列把该 change 的
   `drive/<change>`（或交付 tip）rebase 到 main，经 `scripts/make-public-snapshot.mjs` 能力
   （或等价预览入口）生成 per-change 预览快照，只跑该批 CI + 契约 gate。
   绿 → 一次原子 merge/squash commit 落 main（提交信息带 changeId）；
   红/预览超时 → 只退该批（按 `maxAttemptsBeforeBlocked` 重试后标 blocked 并写具名事件），
   其余批继续排队不冻结。
2. **main 红与批次解耦（`scripts/tide-ci-reader.mjs`）**：
   ci-reader 只把 main 快照红报为独立事故并按既有规则立 `fix-ci-*`（fix-forward），
   MUST NOT 把 main 红传播成其它 change 的 merge 卡 `skip_ci_pending` 等待；
   需要判官基线的 gate 按 `pinGreenBaseline=true` 指向最近绿快照。
3. **合并队列接管 merge 卡收口（`scripts/tide-run-backlog.mjs` / `lib/wave-ledger.js`）**：
   `--merge` 占位卡的 done 由队列的 landed 事件驱动（P1 的「交付在 main」硬判据保持），
   不另起手工 merge 路径。
4. **回归测试 `scripts/test-tide-merge-queue-preview-ci.mjs`**：
   - 正例：两批 change 进队列，一批预览绿 → 原子落 main 且 commit 带 changeId；
   - 负例：一批预览红 → 只退该批（blocked 具名），另一批照常绿落 main；
   - 负例：main 快照红 → ci-reader 只立 fix-ci，不产生其它批 merge 等待；
   - 策略例：预览超时按 `previewTimeoutMin` + `maxAttemptsBeforeBlocked` 标 blocked；
     `pinGreenBaseline` 取最近绿快照。
5. 不改语义：不拆 change、不做批内并行（P2）、不迁 change 状态到 PG（P4）。

## 判据（详见 acceptance.yaml）

- A1：预览绿 → 原子落 main（带 changeId）；预览红 → 只退该批，不冻结别批。
- A2：main 红只报 main + 立 fix-ci；`ci_collateral_wait_hours → 0`（基线 358.1h + 117.4h）。
- A3：策略旋钮生效；准出 `landing_wait_p90_min < 60`（基线 1725.4min）、`merge_backlog_hours → 0`（基线 462.9h / 47 张）。