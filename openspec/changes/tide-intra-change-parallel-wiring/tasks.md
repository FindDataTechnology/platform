# 任务：tide-intra-change-parallel-wiring

- [ ] 1.1 接线 P2：去掉 drive/slot-worker/pull-plan 的 change 级 in-flight 守卫 + run-backlog 真实并发派卡 + 真实入口回归测试
- [ ] 2.1 审核：逐条对拍 proposal 与实现、acceptance.yaml
- [ ] 3.1 验证：`node --test scripts/test-tide-intra-change-parallel.mjs scripts/test-tide-drive.mjs` + 真台账复核 `intra_change_concurrency > 1`