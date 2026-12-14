---
story: none
story_exempt_reason: "预算感知排序（b7 建议②）——调度面机制"
---
# Proposal: tide-budget-aware-ordering

## Why（2026-12-12 05:25，doubao 30/h 窗口打满实证）

额度是当前产品节奏主约束：max-new-per-hour 满窗时 runner 直接留 offered 等下一窗，
但它不区分「同一 lane 的继承轮次」（settle 后自动 regate/needs 推进，不占新额度也
无意义占位）与「新开卡」。结果是窗口边缘时好卡排队、浪费轮次。

## What Changes

runner 在预算拒绝后按优先级重排：优先把本 run 内已 admitted 的卡的多轮推进
（G14 的 promotion/regate）走完，再考虑新开卡；若全被拒则打印「窗口满，N 卡留
offered 待下一窗」并把 harness 建议写进输出（如 doubao 满→建议 claude）。

## 判据

- 窗口满时 runner 输出含显式预算提示 + 不空转（无 max-new-per-hour-for-harness 逐卡重复报）。
