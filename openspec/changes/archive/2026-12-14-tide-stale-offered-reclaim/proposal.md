---
story: none
story_exempt_reason: "台账生命周期机制面（offered 卡的回收路径），产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-stale-offered-reclaim

## Why（2026-12-14 03:00 实测，a2 调查 + 我复核）

10 张 `offered` 卡挂在**已关闭的波次**上 **24-33 小时**：

```
bl-tide-blueprint-change-impact--2.2   33.1h
bl-tide-portable-onboarding-closeout--2.1  31.6h
bl-tide-gate-judgment-quality--1.1     29.2h
bl-lex-private-distribution-full       26.9h
...
```

`requeue` 只收 blocked/cancelled/failed；offered 卡没有任何回收路径——波次关了就没人再读它们。它们既不算 done 也不算失败，在台账里永久悬空（还会影响 admit 的 needs 判定与看板计数）。

## What Changes

1. **波次关闭时自动回收**：`closeWave` 时对仍为 `offered` 且从未 claim 的卡 → 回 `queued`（且若其 needs 已满足则立即可 offer），写 `task.stale_offered_reclaimed` 事件（含原波次 id 与悬空时长）。
2. **tide inspect 增加 heal**：对「offered 且所属波次已闭」的存量卡执行同一回收（一次性清理 10 张存量 + 未来任何漏网）。
3. **不误伤**：有活跃 claim 的卡不动（那是 running 的伪装态）。

## 判据

- 正例：关闭一个仍有 offered 卡的波次 → 该卡回 queued + 事件入台账。
- 负例：offered 且 claim 活跃的卡 MUST NOT 被回收。
- 存量：inspect --apply 后上述 10 张全部离开 offered。
