# 任务：tide-merge-queue-preview-ci

- [ ] 1.1 合并队列骨架 + per-change 合并预览快照（rebase 到 main → 预览 CI/gate）：绿原子落 main 带 changeId、红/超时只退该批；策略读 `lib/tide-policy.js` mergeQueue；单测 `scripts/test-tide-merge-queue-preview-ci.mjs`
- [ ] 1.2 `tide-ci-reader` 预览快照判词 + main 红仅 fix-forward（不传播为其它批 merge 等待）+ `pinGreenBaseline` 基线选择；同文件测试补正负例
- [ ] 1.3 合并队列接管 `--merge` 卡收口（landed 事件驱动，保持 P1「交付在 main」硬判据）；同文件测试补例
- [ ] 2.1 审核：逐条对拍 proposal 与实现、acceptance.yaml
- [ ] 3.1 验证：`node --test scripts/test-tide-merge-queue-preview-ci.mjs` + 复核 `ci_collateral_wait_hours`、`landing_wait_p90_min`、`merge_backlog_hours` 读数