# 任务：tide-landing-truthful

- [ ] 1.1 前滚不再争 main 分支：`worktree add --detach` / 裸仓落地，部署树占 main 也能前滚成功并写 `task.delivery_landed`；去掉 60s 空等；单测 `scripts/test-tide-landing-truthful.mjs`（含修复前的红对照）
- [x] 1.2 merge 卡收口硬判据：交付非 main 祖先时 regate / steward 确定性收口不得落 done；同文件测试补正负例 — 验证：`node --test scripts/test-tide-landing-truthful.mjs` = 14/14 pass（A2 正/负例、老交付主题读法、Q&A/verify-only 豁免、wiring 三处同源、以及两条真进程 e2e）；`scripts/tide-run-backlog.mjs:3842 deliveryLandedOnMain` 为唯一判据，`scripts/tide-regate.mjs:938`、`scripts/tide-drive.mjs:2925`、`scripts/tide-run-backlog.mjs` 自动 regate 三处同用；另 `node --test scripts/test-auto-regate.mjs scripts/test-tide-regate.mjs scripts/test-tide-regate-block-transition.mjs scripts/test-tide-drive.mjs` = 101/101 pass；`npx biome check` 四文件 0 error
- [ ] 2.1 审核：逐条对拍 proposal 与实现、acceptance.yaml
- [ ] 3.1 验证：`node --test scripts/test-tide-landing-truthful.mjs` + 真台账复核（日志不再出现 `already used by worktree`，merge done 卡交付均在 main）
