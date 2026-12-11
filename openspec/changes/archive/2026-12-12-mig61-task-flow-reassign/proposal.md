---
story: none
story_exempt_reason: "6.1 迁移残留测试修复（快照 31 unit shard 5 红，本机复现 6/7）——机制面"
---
# Proposal: mig61-task-flow-reassign

## Why（快照 31 实测）

`scripts/test-task-flow-reassign.mjs`「reassign: attribution survives a restart
verbatim」本机 6/7（1 fail）——restart 场景的 flow attribution 断言与 6.1 装载
契约不一致（与 mig61 各族的同一形态：fixture 按 pre-6.1 重启语义）。

## What Changes

夹具走 6.1 cell 契约（fresh cell / execution-facts），断言意图（attribution 跨
重启逐字保留）保留。

## 判据

- `node --test scripts/test-task-flow-reassign.mjs` 全绿。
