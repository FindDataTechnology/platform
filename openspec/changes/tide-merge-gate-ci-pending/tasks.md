# 任务：tide-merge-gate-ci-pending

> 机器可读计划是 `tasks.yaml`（3 卡：implement → review → verify）；本文件是人工投影，按卡勾选。

- [x] 1.1 [implement] admit 降级分支：missing 只剩 ci ∧ ci=unknown → `env_gated_pending`（`ciOnlyGatePendingOf` 八道窄门；实现交付于 c9846973c，本卡补两条负例） — **verify**: `node --test server/tide-task-plan.test.js` 50/50 绿；`server/tide-task-plan.js` 含 `env_gated_pending`
  - 验证：`node --test server/tide-task-plan.test.js` → tests 50 / pass 50 / fail 0（exit 0）；`grep -c env_gated_pending server/tide-task-plan.js` → 8
  - 红绿对照（`/tmp` 副本变异，不动实现）：删「无可读 checks」窄门 → 该负例红（reason 变 `四检未全点名：缺 …`）；删「gate missing 双源一致性」窄门 → 该负例红（pending 由 false 变 true）；还原后 50/50
  - 本卡交付：`server/tide-task-plan.test.js` 补两条负例（无可读 checks 不降级；gate 自己的 missing 与 checks 不一致不降级）
- [ ] 2.1 [review] 逐条核降级条件窄度 — **verify**: `server/tide-task-plan.js` 含 `ciOnlyGatePendingOf`
- [ ] 3.1 [verify] 重跑判据 — **verify**: `node --test server/tide-task-plan.test.js`
- [ ] change 级终验：lane 分支 change 经 steward 合法合并 — **verify**: 合并后快照覆盖时 ci 自动转 pass（proposal 判据）
