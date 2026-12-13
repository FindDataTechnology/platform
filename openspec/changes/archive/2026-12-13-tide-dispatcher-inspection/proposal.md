---
story: none
story_exempt_reason: "调度岗巡检机制——用户 12-12 22:50 问「哪个岗位用什么样的方式巡检」；本 change 只建调度岗的常设巡检回合载体，不交付产品故事"
---
# Proposal: tide-dispatcher-inspection

## Why（用户 12-12 22:50：「你是安排的哪个岗位用什么样的方式巡检的」）

此前只有机械巡检（`tide inspect`，drive 每轮 `--apply` 前跑——孤儿回收 +
预算泄漏关闭），没有**判断层**巡检：drive 计划的 skip 理由是否合理、卡死形态
（judge spinning / 预留槽是否被池子侵占 / ci-only 卡是否还在烧 worker）没有人
周期性读。用户点破「这本质是个缺陷」。

## What Changes

调度岗（tide-dispatch agent）承接常设巡检回合：

1. 载体卡 `1.1`（role: tide-dispatch）每轮产出 `notes/inspection-<date>.md`：
   - 跑 `tide inspect --json`，记录 reclaim/budget-leak 数字与处置；
   - 跑 `tide drive --dry-run --json`（三模式），逐条读 skip 理由，标注可疑项；
   - 对照台账：ci-only 卡是否有新 worker 会话（验收 b7 口径：应为 0）；
   - lane 数 vs TIDE_LANE_TARGET vs 预留槽：是否满载、merge 队列是否被饿死。
2. launcher 每小时 `--force-redo` 本卡一轮（判断层不需要 4 分钟粒度）。

## 判据

- 卡在 `--force-redo` 下能真跑完并把 note 写进白名单（deliverable-files 探针）；
- note 含四段（inspect 数字 / skip 审查 / ci-only 会话数 / lane 形态）。
