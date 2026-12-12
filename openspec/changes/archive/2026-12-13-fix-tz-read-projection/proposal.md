---
story: none
story_exempt_reason: "6.1 迁移残留的测试修复（快照 28 shard 6 红）——纯机制面，不承诺用户可见行为"
---

# Proposal: fix-tz-read-projection

## Why

`scripts/test-cron-tz-validation.mjs` ⑤/⑥（快照 27 unit shard 6 红点）：
6.1 后 `cron.listJobs()` 的合并是 `{ ...host, ...row }`——row（内核投影）的
`tz: binding.tz ?? cadence.tz` 覆盖 host 记录。存量记录中的非法 tz（如 "Shanghai"）
被 binding 的原值替换，读面「读不重写」的承诺被破坏（测试断言 found.tz === BAD 失败）。

该测试已登记在 `adopt-facet-work-route/notes/2026-12-12-61-migration-residue.md`
（第 48/53 行）的迁移残留清单，但未修复。

## What Changes

二选一（实施岗按三条纪律决定并写 rationale）：
A. 读面合并优先级改为 host.tz 优先于内核 cadence fallback（binding 存在时仍 binding 优先；
   binding 缺失时 host 记录值优先于 cadence 投影）；
B. 测试夹具同步 binding（rec.tz 修改时同步 facetCell 的 binding）——若判定 A 的
   现状是设计意图（binding 是声明面），则把测试改为断言 host 记录可读且 binding
   不被读路径污染。

判据（无论 A/B）：`node --test scripts/test-cron-tz-validation.mjs` 6/6 绿，
且六文件全家桶不回归。

## Non-goals

- 不动 binding 的写入路径。
