---
story: none
story_exempt_reason: "三岗链留痕机制修复（审核/验证岗的结论必须落台账行）——机制面"
---
# Proposal: tide-role-verdict-filing

## Why（2026-12-12 F21，b7 验收侧发现）

f14 全链真跑（backlog-1797027332654-xqum9l）里，2.1 review 卡与 3.1 verify 卡的 agent
回合都 converged（写了 notes/verdict 文件），卡 settle 到 ready——但 `wave_reviews`
零行，admit 对两者的 `:review`/`:verify` 永远回答 missing。真因：

1. `reviewerPromptFor`（scripts/tide-run-backlog.mjs）没有给审核岗**台账入口**
   `tide review-state <taskId> --verdict pass|fail --reasons ...`——它只交代「写 notes/」，
   而 admit 读的是 `wave_reviews` 行（`latestReviewFor`），notes 文件零权重。
2. `verifierPromptFor` 同理：验证岗不知 `node scripts/tide-regate.mjs <taskId> --role verifier`。
   而且 tide-regate **本身不写 review 行**（grep recordReview = 0），所以即使验出 pass，
   verdict 仍停在 task gate 事件里，`:verify` 的 verdict 永远 null。
3. steward prompt（4.1 已修）是同一缺陷族的第三例：三个角色回合都缺「结束动作」。

## What Changes

1. `reviewerPromptFor` 增 FINAL STEP 行：`tide review-state <taskId> --verdict pass|fail --reasons`，
   verdict 词表与退出码对齐 review-state 动词（0=pass 1=block 2=用法错）。
2. `verifierPromptFor` 增 FINAL STEP 行：`node scripts/tide-regate.mjs <taskId> --role verifier`
   ——并修 tide-regate：gate 判定后**同时落 review 行**（`recordReview`，reviewer="tide-verifier"，
   taskId 为该 verify 卡），让 admit 的 `:verify` 判据有行可读。pass 才落 pass；unknown/block 落对应 verdict。
3. mergePlaceholderSpec 不动（4.1 已修）。

## 判据

- 派一个真 review 回合：settle 后 `wave_reviews` 出现该 taskId 的行，`tide admit` 的 missing
  不再含该 `:review`。
- 派一个真 verify 回合：同上，`:verify` 消失。
- 回归：`node --test scripts/test-tide-regate.mjs`、`server/tide-task-plan.test.js` 全绿；
  `node scripts/tide.mjs review-state <id> --verdict pass --reasons x` 行为不变。
