# 任务：tide-admit-review-cross-wave

- [ ] 1.1 admit/board 读面跨波聚合（**task 行与 review 行都按 taskId 跨全部波次取最新**）+ **board 忽略 merge 占位卡的 gate 事件**（merge 卡 acceptance=admit 自指、失败只表达「还在等 admit 通过」，不是实现判定——7e 实证它压过全部 plan 卡 pass） — **verify**: career round-6 真数据 admit 只剩 own-row；旧波 pass + 新波无行 → pass；新波 block + 旧波 pass → block
