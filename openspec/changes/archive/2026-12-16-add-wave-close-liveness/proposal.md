---
story: none
story_exempt_reason: "波次关闭前置 liveness 判定——机制面"
---

# 提案：add-wave-close-liveness —— force-close 前检查 runner 活性

## Why

2026-12-12 巡检发现（缺口 5）：`settle incomplete` 后 wave 立即 force-close，而 runner 还活着。

`settleTask` 把 `incomplete` 映射到 `ready`（wave-ledger.js:SETTLE_TARGET），而 `closeWave(force:true)` 无条件强关——一张卡同时处于「ready 等重派」和「正在被跑」两个状态。下一轮 drive 可能把它交给新 lane，导致重复工作与重派抖动。

## What Changes

- **`applyWaveClose` 前置 liveness 判定**：force-close 前，对 wave 内所有非终态卡的 change_id 做 `pgrep -f "tide-run-backlog\\.mjs --changes <changeId>"` 活性检查。
- **有存活 runner → 拒绝强关**：抛 `WAVE_CLOSE_RUNNER_ALIVE`（附 `aliveChanges`），与 `WAVE_CLOSE_REFUSED` 分开——前者是"还有人在跑"，后者是"有卡没终态"。
- **`force:true` 时仍可 `--allow-running-runner` 覆盖**：与 `tide wave close --force` 语义一致，显式覆盖必须点名。
- **只读活性检查，不杀进程**：不 close session、不 kill runner——liveness 判定是"别踩还在跑的人"，不是"清理"。

## Impact

- `lib/wave-ledger.js`：`applyWaveClose` 增加 liveness 前置检查 + 新错误码 `WAVE_CLOSE_RUNNER_ALIVE`。
- `scripts/tide.mjs`：`tide wave close --force` 语义不变（force 仍强关），但内部先检查 runner 活性，存活时打印警告后继续。
- 不改 `settleTask` 的 `incomplete → ready` 映射（那是正确的——turn 结束了，但 task 没完成）。

## Stories

- 无（机制 change；受益者是所有 wave 关闭路径）。