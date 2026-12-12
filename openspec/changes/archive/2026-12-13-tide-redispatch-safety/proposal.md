---
story: none
story_exempt_reason: "重派安全 G13/G14——机制面"
---

# 提案：tide-redispatch-safety —— 重派不得复位 done 卡 + requeue 一等命令（G13+G9）

## Why

2026-12-12 b7 实证两条同族缺陷：

**G13（严重，会踩掉 done 事实）**：`scripts/tide-run-backlog.mjs:812-822` 的重派 reclaim 循环只拒 active claim，`done/blocked/cancelled` 一律 `deleteTask` 重注册。实证：1.1 gate pass→done 后按 needs 链重派同 change 跑 1.2/1.3，**1.1 被回收重跑**（新 wave running，10 分钟前的 done 事实被覆盖）。若重跑轮偶发红，done 变 blocked——刚攒的完成记录被踩。

**G9（恢复面缺失）**：cancelled/blocked 卡无 `tide requeue` 原位重跑入口，只能整 change 重派（连累 done 卡）。

## What Changes

- **reclaim 判据**：`existing.status === "done" && !has("force-redo")` → **跳过该卡**（不出卡、不 offer，打印一行说明）；blocked/cancelled 保留现行为（等价于 requeue，见下条）；`--force-redo <taskId>` 显式重跑（记 `task.forced_redo` 事件）。
- **`tide requeue <taskId>`**：cancelled/blocked → ready（保同 wave），复用 `lib/wave-ledger.js` 的 reworkTask 扩展或新函数；同时识别并清理孤儿 claim（task terminal 但 claim active）。
- **needs 链语义**：needs 只发「未 done」的卡——done 的前置天然满足，不重跑。

## Impact

- `scripts/tide-run-backlog.mjs`（reclaim 循环）、`scripts/tide.mjs`（requeue 动词）、`lib/wave-ledger.js`。
- 与 tide-wave-recovery-cli 同族（恢复命令全覆盖），本卡管「重派不踩 done + 单卡 requeue」。

## Stories

- 无（机制 change）。
