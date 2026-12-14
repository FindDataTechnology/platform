---
stories: [us-tide-aging-no-starvation]
---

## Stories

- us-tide-aging-no-starvation

# Proposal: tide-rework-inline-priority

## Why（用户 2026-12-15 06:15 点破的架构错位）

用户原话：「这里应该用 priority 来控制吧？而且改了后修打回的情况，应该 priority 的优先级更高才对吧」。

核对代码后确认这个直觉指向一个真实错位：
- `lib/tide-pool.js::MODE_RANK` 已声明 `rework: 0`（排序第一优先）——语义上修打回
  的活本来就该先拿到槽位；
- 但 `MODE_RANK` 只在**同一轮** `rankDispatchable` 内生效，而 launcher 把 rework
  拆成独立轮次（每 3min 一拍、limit 10），主 pool 轮每 15s 一拍——两个工序根本
  不在同一队列排队。修旧活的节奏比发新活慢 12 倍，与 MODE_RANK 语义相反。
- 实测（2026-12-15 05:05）：46 张 blocked review/verify 积压（30+ change），
  rework 轮 free=12 却每拍只发 6-10——积压消化速度受拍频而非槽位限制。
- 后果链：blocked 判词回流慢 → implement 卡迟迟不重做 → change 卡在 admit 前 →
  池子里真正可发的新活反而变少（见同日「20 槽为什么没占满」实测：ready 68 张中
  真可派仅 48，其余都在等 rework 或 ci）。

## What Changes

主轮（不带 `--rework` 的 `tide drive`）的 `planRound` 在计算 launch 时，除
pool/steward/first_dispatch 外**同时**产出 rework 候选（谓词与 --rework 轮完全
相同，含 ciOnlyBlocked / tree-unchanged / merge-placeholder 排除），让它们进入
同一次 `rankDispatchable` 混排——`MODE_RANK.rework = 0` 从此真实生效：槽位紧张
时修打回的 change 先于发新活的 change。

launcher 的独立 --rework 轮保留为兜底（in-flight guard 会让重复候选自然跳过），
不删——渐进切换，出问题回滚面是单个配置行。

## 判据

- 单测：混合候选（rework ×N + pool ×M，N+M > limit）经 rankDispatchable 后，
  slice 内 rework 候选全部先于 pool 候选（现有 MODE_RANK 语义在混排下生效）；
- 单测负例：无 blocked review/verify 的 change 不产生 rework 候选（不误伤）；
- 真台账探针：主轮 `drive --dry-run` 输出含 `(rework)` 行（当前台账 46 张
  blocked 判词卡，判据必然可触发——criterion-must-fire-on-real-data）；
- 既有 `scripts/test-tide-drive.mjs` 42 测不回归。

## Out of Scope

- 不动 MODE_RANK 数值（语义已正确，问题在执行面接线）；
- 不动 --rework 独立轮的参数（拍频/limit 已由 launcher 12-15 06:15 调过）。
