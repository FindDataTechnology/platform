# 任务：tide-admit-review-cross-wave

- [x] 1.1 admit/board 读面跨波聚合（**task 行与 review 行都按 taskId 跨全部波次取最新**）+ **board 忽略 merge 占位卡的 gate 事件**（merge 卡 acceptance=admit 自指、失败只表达「还在等 admit 通过」，不是实现判定——7e 实证它压过全部 plan 卡 pass） — **verify**: career round-6 真数据 admit 只剩 own-row；旧波 pass + 新波无行 → pass；新波 block + 旧波 pass → block
  - 验证（2026-12-12）：`node scripts/tide.mjs admit --change career-wave1-compat-entry --json` → exit 0、ok=true、missing=[]（7 张 implement done/pass + 3.1 review pass + 4.1 verify pass，merge 占位卡与 legacy 整卡不进证据）；`node --test server/tide-task-plan.test.js` 50 pass；`node --test test/tide-admit.test.mjs` 13 pass；临时台账三例：旧波 pass+新波无行→exit 0、新波 block+旧波 pass→missing `bl-x--2.1:review`、merge 卡 fail gate 事件被 board 忽略（gateVerdict=pass）。
