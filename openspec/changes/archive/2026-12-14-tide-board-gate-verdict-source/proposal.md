---
story: none
story_exempt_reason: "board gate 读面取 lane 自报而非审核判词（F23：gate pass ≠ reviewer verdict 的读面分叉）——机制面"
---
# Proposal: tide-board-gate-verdict-source

## Why（2026-12-12 09:22，b7 实测 + 我复核）

`tide blueprint board` 对 career-wave1-compat-entry 显示 `gateVerdict: pass`（3 条故事被标 pass 关联），
而该 change 实况是：审核岗 wave_reviews 最新 = **block**（09:12:27 round-1，M1 footer 数据丢失等 6 条），
merge 卡 gate = block（缺 acceptance），`tide admit` 正确拒绝。

真因（`scripts/tide-blueprint.mjs::gatesFromLedger`）：
- 只扫 `task_events` 的 `task.gate*`（**lane 自报的收敛自检**，09:13:06 byRole=reviewer 的 pass）；
- **完全不读 `wave_reviews`**（审核岗裁决的唯一载体）；
- 且 RANK `pass > fail/block > unknown` 在「同 task 内跨时间」上把 pass 压过更晚的 block——
  该 RANK 的本意（防 stray unknown 覆盖 judged pass，12-11 实测）是对的，但被扩用成「pass 永远最高」。

语义分叉：`task.gate` = lane 执行结果；`wave_reviews` = 审核岗裁决。gate pass ≠ reviewer verdict
（用户纪律原话）。board 读错了源。

## What Changes

1. `gatesFromLedger` 增读 `listReviews`：对每个 change，审核岗最新 verdict=block/fail **压过**同 change
   的 lane 自报 pass（「审核岗打回」是结论，直到重审通过）；pass 行不反向覆盖（review 通过只说明
   审核面过，执行面以 gate 为准——两者都要过）。合并语义：verdict = 两组都 pass 才 pass；
   任一 block → block；env_gated_pending 保留。
2. RANK 的作用域收窄：只在同一数据源（同 task 的 gate 事件流 / 同 task 的 review 行流）内部做
   「同类事件取最优」，**不跨源比较**。
3. 看板行同时给 `gateVerdict`（执行面）与 `reviewVerdict`（审核面），story 判定要求两者都过
   （保留现 verdict 词汇，`changes[]` 行加字段）。

## 判据

- 回归用例（必须先红）：给定 wave_reviews 最新 block + task.gate pass → board 显示 block。
- 真数据：career 三条故事落 block 关联（与 admit 一致）；重审 pass 后自动转 pass。
- 现 pass 正常路径不变：全 pass 的 dls/f21 等在 board 保持 pass。
