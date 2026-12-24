---
stories: [us-tide-merge-queue-preview-ci]
lane: deep
---

# Proposal: tide-merge-queue-wiring

## Why（2026-12-24，P3 上线补尾）

`tide-merge-queue-preview-ci` 已合入归档，但 `scripts/tide-merge-queue.mjs` 没有任何调度/lanchd 调用点
（全仓非测试引用只有注释与 `tide-ci-reader.mjs` 的 policy 读取），PG `task_events` 里 `merge_queue.*` 0 条：
线上 `merge_backlog_hours`、`ci_collateral_wait_hours`、`landing_wait_p90_min` 均未改善。只交引擎不接线，不算上线。

## What Changes

1. **把合并队列接进真实调度入口**：在 `tide-drive` 的拍或 `tide-launch.sh` 的独立队列轮中，自动发现可 landing 的 change（非 merge 卡 + review/verify 全通过 / merge 卡 ready）并调用 `runMergeQueue`，无需人工 `--job`；队列按策略生成 per-change 预览快照、跑该批 CI、绿则原子落 main 带 changeId，红/超时只退该批并具名事件。
2. **ci-reader 预览判词 + main 红隔离**：`tide-ci-reader.mjs` 按预览快照给该批判词；main 快照红只报 main 事故并按既有规则立 `fix-ci-*`，不传播成其它 change 的 `skip_ci_pending`；`pinGreenBaseline` 取最近绿快照。
3. **merge 卡由 landed 事件收口**：只有队列 landed 事件允许 merge 卡 done（保持 P1「交付是 main 祖先」硬判据）；队列 blocked 时 merge 卡保持 ready/blocked 并带具名事件。
4. **回归测试**：走真实调度入口（导出 tick / CLI 模式）并用可注入 git/CI 依赖验证：绿原子落 main 带 changeId、红只退该批另一批照常落、事件 `merge_queue.*` 可读、旧实现（无调用点）红对照。

## 判据

- A1：预览绿 → 原子落 main（带 changeId）；红 → 只退该批，不冻结别批。
- A2：main 红只报 main + 立 fix-ci；不产生其它 change merge 等待。
- A3：策略旋钮生效；线上 `merge_queue.*` 事件非 0，`merge_backlog_hours` / `landing_wait_p90_min` / `ci_collateral_wait_hours` 改善。