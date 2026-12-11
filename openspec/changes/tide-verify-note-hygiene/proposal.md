---
story: none
story_exempt_reason: "verify 笔记卫生（F2）——机制面"
---

# Proposal: tide-verify-note-hygiene

## Why

regate 每跑一次写一个 `notes/verify-<epoch>.md`（今晚产生 60+ 个、git 里已收编 20+ 个），
同一卡多次 regate 产生几乎相同的文件。证据组织化变成垃圾桶（F2，.scratch FINDINGS）。

## What Changes

同一 taskId 的 verify 笔记按「卡+gate 指纹」幂等：最新结论覆盖写一个
`notes/verify-<taskId>.md`（历史见 task_events 已有 gate_settled 全量），
不再按时间戳堆积。

## 判据

- 对同一卡 regate 两次 → notes/ 下该卡只有 1 个文件且内容是第二次的
- chain-probes 或 gate detail 能指到「证据文件路径」
