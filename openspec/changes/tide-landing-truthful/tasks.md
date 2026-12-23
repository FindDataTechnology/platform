# 任务：tide-landing-truthful

- [ ] 1.1 前滚不再争 main 分支：`worktree add --detach` / 裸仓落地，部署树占 main 也能前滚成功并写 `task.delivery_landed`；去掉 60s 空等；单测 `scripts/test-tide-landing-truthful.mjs`（含修复前的红对照）
- [ ] 1.2 merge 卡收口硬判据：交付非 main 祖先时 regate / steward 确定性收口不得落 done；同文件测试补正负例
- [ ] 2.1 审核：逐条对拍 proposal 与实现、acceptance.yaml
- [ ] 3.1 验证：`node --test scripts/test-tide-landing-truthful.mjs` + 真台账复核（日志不再出现 `already used by worktree`，merge done 卡交付均在 main）