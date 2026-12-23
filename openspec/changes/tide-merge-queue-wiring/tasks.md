# 任务：tide-merge-queue-wiring

- [ ] 1.1 接线 P3：把 tide-merge-queue 接入 drive/launchd 调度入口 + ci-reader 预览判词/main 红隔离 + merge 卡由 landed 事件收口 + 真实入口回归测试
- [ ] 2.1 审核：逐条对拍 proposal 与实现、acceptance.yaml
- [ ] 3.1 验证：`node --test scripts/test-tide-merge-queue-preview-ci.mjs` + 真台账 `merge_queue.*` 事件非 0 与指标复核