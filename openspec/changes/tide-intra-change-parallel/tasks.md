# 任务：tide-intra-change-parallel

- [ ] 1.1 claim 下沉到卡：同 change 白名单不相交的卡可并行领多槽（上限取 `lib/tide-policy.js` `batch.maxConcurrentCardsPerChange`，默认 3），相交按 `conflictPolicy=serialize` 串行；单测 `scripts/test-tide-intra-change-parallel.mjs`（含旧写法红对照）
- [x] 1.2 `drive/<change>` 小步集成：卡 done 即 rebase/merge 进集成分支并写事件，冲突标 blocked 具名；同文件测试补正例与冲突例。验证：`node --test scripts/test-tide-intra-change-parallel.mjs` → tests 18 / pass 18 / fail 0；本轮补两条（`ref CAS 连续被抢 → ref_race_exhausted 具名落痕`、`tasks.yaml policy: → card.source.tide.intraChangePolicy → claim 闸按上限 1 拒`），改前均红（`planTaskEntryOf is not a function`；`reason=integrate_failed` 而非 `ref_race_exhausted`），改后绿；`node --test lib/delivery-land.test.js` → 13/13 pass。
- [ ] 2.1 审核：逐条对拍 proposal 与实现、acceptance.yaml
- [ ] 3.1 验证：`node --test scripts/test-tide-intra-change-parallel.mjs` + 灰度 1–2 个小 change 复核并发读数
