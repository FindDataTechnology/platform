---
story: none
story_exempt_reason: "admit review 读面跨波取最新行（旧波 pass 被新波无行遮蔽的脆弱点）——机制面"
---
# Proposal: tide-admit-review-cross-wave

## Why（2026-12-12 08:50，career 排查时发现）

`findChangeWave` 返回**最新**带有该 change 任务行的波次，`admit` 随后
`listReviews(waveId, {changeId})` **只读那一波**。形态：若某 taskId 的 pass 行落在旧波、
新波里该 taskId 没有新行（回合漏落——F21 之前常见），admit 的回答从 pass 倒退成
「无表态」，清单里多一条 `:review`。今天 career 恰好新波里有 block 行没咬到，
但机制上「最新判定被更早的判定遮蔽」与 `latestReviewFor` 的语义（取最新）自相矛盾。

## What Changes

admit 的 review 读面改为跨波次聚合：对该 change 的每个 review/verify taskId，
在所有波次的 `wave_reviews` 里取 at 最新的一行（taskId 维度），不再只看最新波。
`latestReviewFor(round)` 的 round 语义保留为同波 tie-break。

## 判据

- 构造：pass 落旧波、新波无行 → admit 读到 pass（不再倒退为 missing）。
- 回归：新波有 block、旧波 pass → admit 读到 block（现行为不变）。
- review-state / tide-regate 的写面不动。
