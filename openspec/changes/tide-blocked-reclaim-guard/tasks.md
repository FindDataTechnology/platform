# 任务：tide-blocked-reclaim-guard

- [x] 1.1 reclaimDecision 树未变守卫 + planRound 前置全 blocked 过滤 + 3ms 重试封顶 + 单测（正负例；新测试须含 done→skip_done 与树变→reclaim 回归断言）
  验证：`node --test scripts/test-tide-blocked-reclaim-guard.mjs` → 22 pass / 0 fail（含 done→skip_done 与树变→reclaim 回归断言）；`node --test scripts/tide.test.mjs` → 32 pass / 0 fail；`node --test scripts/test-unit-shard-coverage.mjs` → 8/8（新测试在 scripts/ 车道内）；连带跑 `test-tide-verdict-idempotency.mjs` 15/15。
  注：treeChangedSince 已一并接线到 runner（changeTreeChangedSinceOf，git log 真值）与 drive（blockedTaskIds + treeMovedAfterBlock → c.treeChangedSince），1.2 只剩复核。
- [ ] 1.2 把 treeChangedSince 接线到 runner 与 drive（git log 真值）
- [ ] 2.1 审核
- [ ] 3.1 验证：真台账复跑 + strict
