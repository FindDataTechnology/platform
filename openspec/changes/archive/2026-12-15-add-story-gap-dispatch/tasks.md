# 任务：add-story-gap-dispatch

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [ ] 1.1 故事缺口纯函数（storyGapScan + claimedStoriesFromPlans）+ drive 接线 — **verify**: node --test scripts/test-story-gap-scan.mjs
- [ ] 2.1 review：故事缺口判据与 blueprint board 对拍（含 drive 接线与认领扣除） — **verify**: notes/review.md 含「判据」
- [x] 3.1 verify：openspec validate --strict — 验证：`npx openspec validate add-story-gap-dispatch --strict` → `Change 'add-story-gap-dispatch' is valid`（rc=0）