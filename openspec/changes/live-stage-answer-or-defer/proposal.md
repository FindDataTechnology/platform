---
stories: [S-live-answer-or-defer]
---

# live-stage-answer-or-defer — 命中语料照讲，未命中如实待补且重复提问不重复记账

## Stories

- `S-live-answer-or-defer` — 弹幕命中语料条目时立刻返回 hook+body+cta 三段回答并带对应舞台意图（`video:` / `browse:`）；语料完全未覆盖时如实说明并登记待补，同一问题重复问（含空白差异）复用原待补编号、不追加新记录

## 为什么

直播时观众的问题分两类：语料覆盖到的要立刻照稿讲并联动舞台，没覆盖到的不能临场编、也不能当场卡住。
`live-stage/server/intro.mjs` 已有命中匹配与未命中兜底话术，但 `registerFollowup` 每次调用都无条件
`appendFileSync` —— 同一个问题被反复问就会在 `followups.jsonl` 里刷出一串重复待补条目，
与故事 A2「同一问题重复问不产生重复待补记录」不符。

## 做什么

1. **A1 命中三段 + 舞台意图**：`answer(text, user, scene)` 走仓内真语料（`content/active.json` → `corpora/live.v1.json` + `recipes.json`）命中 `promo-video` / `showcase` 等条目，speech 首段为 hook、中段为 body、末段为 cta，并返回 `intent`（如 `video:tide-v5`、`browse:showcase`）。
2. **A2 未见问题如实待补 + 去重**：`registerFollowup(text, user)` 先按 `norm(text)`（小写 + 去空白）在 `followups.jsonl` 里查已有记录，命中则返回原 `no` 且不追加；只有新问题才分配下一个编号并追加。兜底话术仍含「没有核实过的答案」「不瞎编」「待补第 N 号」，且重复问返回同一编号。

## 验收

- `node --test live-stage/test/answer-or-defer.test.mjs` 2/2 绿：真子进程 import `live-stage/server/intro.mjs` 读仓内真语料，运行态写 `LIVE_STAGE_ROOT` 临时目录。
