---
stories: [us-tide-coordinator-schedules]
---

## Stories

- us-tide-coordinator-schedules

# Proposal: tide-coordinator-scheduling

## Why（用户 goal：岗位各尽其能，不做机械流水线）

用户原话：「应该有专门的岗位来协调到底card应该怎么安排，不是机械的change流水线」。
现状：dispatcher 岗存在（rolePrefs 配了 claude/fable，每小时巡检回合），但职责是
巡检报告，不是排期。排期本身是 rankDispatchable 的纯机械排序。

## What Changes

1. 协调岗回合产出版次计划（plans[]：批次/change 集合/harness/理由），**影子模式**
   先跑：每拍统计与机械排期的一致率，分歧项与分歧后果进 wave_events。
2. 一致率与分歧效果达标 + 人确认后，drive 的 launch 顺序来自协调岗计划；开关
   回滚到机械排期（字节等价）。
3. 边界：只做排期（何时发/发什么批/harness），不做新 change 立案（proposer 的
   发现语义）。

## 判据

见蓝图 A1/A2/A3。
