# Tasks

## 1. run-backlog 接 budget

- [x] 1.1 `scripts/tide-run-backlog.mjs`：dispatch 每个 task 前调 `admitSession({sessionId, taskId, agent: <harness>, perHarness, total, limits})`；任务终态（done/blocked/failed/cancelled）后 `closeSession`；进程退出兜底关闭本轮全部 — **verify**: 派发一条任务后 `session_budget` 出现 open 行、收尾后 closed；崩溃夹具下兜底关闭生效
- [x] 1.2 拒绝语义：admit 被拒 → task 留 offered（不转态）、拒绝记录进 `session_budget_refusals`、报告行含原因 — **verify**: maxLive=3 + 4 条任务夹具：第 4 条留 offered、refusals 有记录、status 非 blocked/failed
- [x] 1.3 limits 与 bypass 可注入（测试用宽松预算/显式 bypass），生产默认必须开 — **verify**: 注入宽松 limits 下既有 run-backlog 测试全绿（零新红）；生产默认路径断言 admit 调用发生

## 2. 对齐闸语义断言

- [x] 2.1 `scripts/verify-fleet-capacity-alignment.mjs` 增加断言：`tide-run-backlog.mjs` 源码含 `admitSession` 与 `closeSession` 调用；缺则非零退出并指名 — **verify**: 负例自证——注释掉接线后闸红且报出缺失项；恢复后绿
- [x] 2.2 既有数字比对保留不动 — **verify**: 数字对齐用例行为不变

## 3. 与 cancel 的协作（随 tide-task-cancel 落地）

- [x] 3.1（核：cancelTask 内 UPDATE session_budget SET closed_at WHERE task_id=?，test/tide-budget-cancel-close 1/1） 取消任务时关闭其 open 的 budget 行（若存在） — **verify**: 取消 running 任务后 `tide budget status` 的 live 减一

## 4. 真实验收与收口

- [x] 4.1（证据 notes/4.1-*：隔离 /tmp 台账 + 隔离 FACET_HOME 真派发 1 条；`tide budget` free=5→4→5（live 2→3→2，+1/-1），`session_budget` 行 open 10:15:34.311Z→closed 10:15:43.506Z，refusals 空） 真派发一次：`tide budget status` 前后 live +1/-1，与 `session_budget` 表一致 — **verify**: 证据落 notes/；数值逐项对齐
- [ ] 4.2（BLOCKED(needs-environment)：需真机/真 harness 上 conductor round 与 tide dispatch 同库并发；本地进程级并发夹具 notes/4.2-concurrency-fixture.test.mjs 为辅助证据、不构成本轮验收，保持未勾。解除条件：在有真 facet/ACP 的机器同时跑两路径，观测 `tide budget` 的 live == 两路径在跑会话数） conductor 与 run-backlog 并发一条：live 聚合正确（两路径同表同谓词） — **verify**: 并发夹具或真机证据
- [x] 4.3（`openspec validate tide-budget-enforcement --strict` exit 0；归档后 `openspec validate tide-budget-parity --type spec --strict` 亦 valid；spec delta 目录校正为 `tide-budget-parity` 后归档；备份 /tmp/tide-budget-enforcement-backup-20261211-181637 + notes/pre-archive/） `openspec validate tide-budget-enforcement --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 tide-budget-parity

## Workflow follow-up

- 3.x 依赖 tide-task-cancel；两 change 并行时按落地顺序补勾。
- 跨机预算汇总不在本变更（本地 fleets.db 记账）。
