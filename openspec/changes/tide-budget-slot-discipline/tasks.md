# 任务：tide-budget-slot-discipline

- [x] 1.1 派发循环改「预检只读 + 派发时一次 admit」，删冗余 refusal 写入
  - 实现：scripts/tide-run-backlog.mjs 派发循环改为「预检只读 + 派发时一次 admit」
  - 新增：precheckBudgetSlot 纯函数（可单测）
  - 测试：scripts/test-budget-slot-discipline.mjs 6/6 通过
  - 验收：slot-discipline-tests (node --test scripts/test-budget-slot-discipline.mjs) 通过
  - 验收：no-double-window-count (closeSession 存在时测试仍通过) 通过
- [ ] 1.2 边界测试（正/负/窗口三形态）+ 修 steward/per-pack fixture
- [ ] 2.1 审核
- [ ] 3.1 验证：真实 lane 上 open=running 恒等 + 窗口拒绝单条
