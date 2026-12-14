---
stories: [us-tide-task-pool-decoupled]
---

## Stories

- us-tide-task-pool-decoupled

# Proposal: tide-no-deliverable-escalation

## Why（finddata-39 巡检 19:35 量化，2026-12-14 复核）

执行岗 doubao 的 **opening_only 空转**是「消化慢」的主因之一：最近 6h 的
`task.convergence` 事件按 claim agent 分组实测——**backlog-doubao 170 轮中 77 轮
`opening_only_no_deliverable`（45.3%）**，backlog-claude 仅 4 轮 0 空转。今晚 2h 内
11 张卡各吃满 3 轮空转（skill-suite--1.1 / task-pool--1.1 / role-write-face-lockdown--2.1
/ harness-usage-skill--1.1 / facet-pack-dashboard--1.1 / progress-digest--1.2 /
blueprint-evidence--1.1 等），反复 ready/blocked → rework → 再派 doubao。

`tide-convergence-corrective` 只教「同一 harness 下一轮改正」，没有**换人**机制：
空转两轮后第三轮照旧落 doubao，继续空转。恢复路径唯一确定：**连续 N 轮
不出活的卡，下一轮强制换到另一个已配置 harness（claude）**，并留痕。

**不出活是两个家族**（finddata-39 21:40 补充，本机台账复核）：
`opening_only_no_deliverable`（说得快不干）与 `turn_timeout`（干不完——
doubao 死线 20min、claude 40min，同一张卡换 claude 常能做完）。本 change 的
1.1 自己就是 turn_timeout 的死法（2026-12-14 20:02，0 文件）——换人判据必须
同时覆盖两族，否则机制对自己无效。`shouldEscalateHarness` 收 reason 集合：

    ESCALATABLE_REASONS = { opening_only_no_deliverable, turn_timeout }

连续 2 轮同族（或混合）即可换人；`deliverable_unobservable` 暂不列入
（可能是观察面故障而非模型能力问题，留第二批复核）。

## What Changes

- `resolveCardHarness`（scripts/tide-run-backlog.mjs:3459）读取该卡最近 N 条
  收敛记录（`task.convergence` 事件 ∪ 最近一条 settle 的 evidenceRef.rounds，
  两个写面都读——1.1 的 turn_timeout 只出现在后者）：连续 2 轮
  `reason ∈ ESCALATABLE_REASONS` → 本次强制返
  `{harness:"claude", via:"no-deliverable-escalation"}`，优先于
  tiering/rolePref/declared（**事实压过意图**，declared 也换，留痕说明）。
- 换人时写 `task.harness_escalated` 事件（任务卡、从哪个 harness、reasons）。
- 纯函数抽离（`shouldEscalateHarness(rounds, {threshold:2})`）便于单测；
  resolveCardHarness 只做 I/O 接线。

## Stories

- us-tide-task-pool-decoupled（空转 lane 正是本故事 A2 的负面形状）
