---
story: none
story_exempt_reason: "lane 结束主动通知机制（用户点题：通知不该靠协调岗记得挂监听）——机制面"
---
# Proposal: tide-watch-notify

## Why（用户 2026-12-12 05:20 点题）

协调岗等 lane 完成只能靠 sleep 轮询（设计缺陷，用户点破）或临时挂监听（靠记得，更糟）。
台账 task_events 已是真源——缺一个「终态转换 → 通知流」的常驻读者。它应是 tide 自带的
机制：任何调用方（Monitor/CI/另一个 agent）订阅一次就拿到逐事件通知，含 wave.closed。

## What Changes

1. `tide watch [--since <iso|epoch>] [--follow] [--json]`：tail task_events，把
   task.transition→done/blocked/failed/cancelled 与 wave.closed 逐行打印（一行=一事件），
   --follow 常驻；默认在所有开放波关闭后退出。
2. runner 收尾已有 closeWave——补记 `wave.closed` 事件 detail（changeIds、done/blocked 计数），
   让 watch 有完整的收口事件。
3. （可选，后续卡）launchd 常驻版写 ~/.facet/tide-notify.log 供人读。

## 判据

- 一次 dispatch 后 `tide watch --since <起跑时刻>` 逐行输出该 run 的每个卡终态与 wave.closed，
  exit 0；不 sleep 不轮询也能等到。
