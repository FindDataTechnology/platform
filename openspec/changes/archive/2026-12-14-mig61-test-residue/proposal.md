---
story: none
story_exempt_reason: "6.1 存储契约迁移的测试残留清理——机制面"
---

# Proposal: mig61-test-residue

## Why

快照 27 暴露 5 个 unit shard 红、四族形态（b5 定性 + 主树全部复现）：

1. `test-cron-maxruns-cron.mjs` 4/7：maxRuns 计数/firing handle 语义
2. `test-cron-softstop-outcome.mjs` 4/6：③ 断言 jobs.json 落盘——6.1 后 legacy mirror
   只在存在旧文件且投影行变更时写；刚建 job 的新安装没有 jobs.json（测试期望旧契约）
3. `test-task-retry-policy.mjs` 2/11：`null (reading 'state')`——retry fixture 的
   reload 路径与 cell 装载不一致
4. `test-task-flow-e2e.mjs` 2/3：「8.2 rollback rehearsal … survives the reload」
5. `test-cron-tz-validation.mjs` 5/6（已由 fix-tz-read-projection 承接）

根因统一：6.1 把调度权威移到内核 cell，legacy jobs.json 从「真源」降为「兼容镜像」，
一圈测试与消费者仍按旧读写契约断言。`adopt-facet-work-route/notes/2026-12-12-61-migration-residue.md`
已预告「mig61 lane 范围应扩到 6 个测试」。

## What Changes

逐文件修：测试夹具改用 cell 契约（saveTasks/await idle 的真实路径），或实现侧补上
旧契约仍需要的兼容写。每条选择写 rationale。

## Non-goals

- 不动 fix-tz-read-projection 的文件（tz-validation 归它）。
