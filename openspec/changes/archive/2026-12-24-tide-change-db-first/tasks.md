# 任务：tide-change-db-first

- [ ] 1.1 PG `changes` 表 + 迁移 + 从现有 openspec（含 archive）幂等回填；单测 `scripts/test-tide-change-db-first.mjs`
- [ ] 1.2 `changes` 行 → openspec 文件渲染器（proposal/tasks/tasks.yaml/.openspec.yaml 等价幂等）；立案只写 PG、下一拍可调度；同文件测试补正例
- [ ] 1.3 调度读面切 PG：drive/run-backlog 从 PG 派生 change 清单与 pull-plan，去掉 change-level mode 特判；同文件测试补旧文件缺失仍可调度
- [ ] 2.1 审核：逐条对拍 proposal 与实现、acceptance.yaml
- [ ] 3.1 验证：`node --test scripts/test-tide-change-db-first.mjs` + 真台账复核（无 change dir missing 空转、仅 PG 立案可被 first_dispatch）