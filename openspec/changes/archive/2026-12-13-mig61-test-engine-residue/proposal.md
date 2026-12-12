---
story: none
story_exempt_reason: "6.1 迁移残留的测试夹具修复（快照 30 unit shard 4，31/36 fail）——机制面"
---
# Proposal: mig61-test-engine-residue

## Why（b5 定性 2026-12-12 03:28，本机复现 5/36）

`scripts/test-task-engine.mjs` 31 fail，与 mig61 四族同形态的**第五族**：`boot()`
直接调 `engine.initTaskEngine()` 不挂 cell；6.1 后 `loadTasks()` 在无 work route 时
是 in-memory only（jobs.json 读取链已删，只剩 facetWorkCell.importJobs() +
hydrateTaskRecords()），测试夹具写的仍是 pre-6.1 的文件装载契约。

## What Changes

测试夹具改走 6.1 契约（同 mig61 1.1/2.1/2.2 的模式：boot 挂 fresh cell /
resetFacetWorkCellForTests / seed 旧 jobs.json 或断言 execution-facts.json）。
断言意图逐条保留。

## 判据

- `node --test scripts/test-task-engine.mjs` 全绿，六文件全家桶不回归。
