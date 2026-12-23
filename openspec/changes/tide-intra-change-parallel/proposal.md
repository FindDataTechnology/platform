---
stories: [us-tide-intra-change-parallel]
lane: deep
---

# Proposal: tide-intra-change-parallel

## Stories

- us-tide-intra-change-parallel

## Why（2026-12-23，change 事务化 P2）

P0 实测 7d（`docs/tide-change-batch-design.md` §1）：`intra_change_concurrency` = **1.00**、
`intra_change_parallel_share` = **0.1%**（223 个活跃 change 平均同 change 并发 1.00，仅 3/223
出现过同批并行；18 槽 = 18 个不同 change）。同一 change 里白名单不相交的卡被迫按
「卡数 × 单卡时长」串行排队——这是「多个卡一起做」收益最大的缺口。

`lib/tide-policy.js`（tide-policy/v1）已有默认策略 `batch.maxConcurrentCardsPerChange=3`、
`batch.conflictPolicy="serialize"`，但 P0 只用于观测归因（`policySha`），**尚未接入调度**。

## What Changes

1. **claim 下沉到卡（`scripts/tide-run-backlog.mjs` / `lib/wave-ledger.js`）**：
   槽位选卡不再因为「同 change 已有卡在跑」而整 change 跳过；满足
   `needs` 已满足 ∧ 与同 change 当前 running/leased 卡 `file_whitelist` 不相交 ∧
   同 change 并发 < `batch.maxConcurrentCardsPerChange` 的卡可被并行领取。
   白名单相交按 `conflictPolicy="serialize"` 保持 queued/offered，绝不并行写同一文件。
   策略值真正从 `lib/tide-policy.js` 读取（含 change 级 override）。
2. **`drive/<change>` 小步集成（`lib/delivery-land.js` / `scripts/tide-run-backlog.mjs`）**：
   同 change 任一卡 done 即把交付小步 rebase/merge 进 `drive/<change>` 集成分支并写事件
   （`task.delivery_integrated` 或等价）；冲突时该卡标 blocked 并具名，不等其余卡全 done
   才第一次合。
3. **灰度**：默认策略不变，先只对 1–2 个小 change 用 `~/.facet/tide-policy.json` 或
   change 级 override 打开；观测 `intra_change_concurrency` / `intra_change_parallel_share`
   上升且无同文件冲突后再全量。
4. **回归测试 `scripts/test-tide-intra-change-parallel.mjs`**（含修复前红对照）：
   - 正例：同 change 两张白名单不相交、needs 满足的卡并行被两个槽领取（并发 > 1）；
   - 负例：白名单相交的两卡不并行（serialize）；
   - 正例：同 change 并发达到上限（默认 3）后第 4 张不领取；
   - 正例：第一张卡 done 即小步合入 `drive/<change>`，冲突时标 blocked 留痕；
   - 对照：恢复「change 有 running 卡即跳过」旧写法，正例变红。
5. 不改语义：不拆 change、不接合并队列/预览 CI（P3）、不迁 change 状态到 PG（P4）。

## 判据（详见 acceptance.yaml）

- A1：同 change 白名单不相交卡并行占多槽 → `intra_change_concurrency > 1`、`parallel_share > 0`，并发上限取策略。
- A2：白名单相交的卡串行（负例），不并行写同一文件。
- A3：卡 done 即小步 rebase 合入 `drive/<change>`，冲突标 blocked 具名。