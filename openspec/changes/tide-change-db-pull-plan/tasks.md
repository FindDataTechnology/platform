# 任务：tide-change-db-pull-plan

- [ ] 1.1 完成 P4 1.3：drive/run-backlog 的 change 发现、phase、卡面、pull-plan 改为从 PG 派生；去掉 change-level mode 特判；phase/landed_sha 回写；真实入口测试含旧实现红对照
- [ ] 2.1 审核：逐条对拍 proposal 与实现、acceptance.yaml
- [ ] 3.1 验证：`node --test scripts/test-tide-change-db-first.mjs` + 真台账复核（仅 PG 立案可被 first_dispatch）