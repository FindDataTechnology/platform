# Tasks: fix-fleet-operator-pause-durability

> 本 change 只立规格，代码实施在批准后单独落（按项目规则改 release 线并出片滚版）。

## 1. 规格（本单内完成）

- [x] 1.1 `specs/agent-fleet-core/spec.md`：1 条 ADDED Requirement + 5 个 Scenario——验证：`openspec validate fix-fleet-operator-pause-durability --strict` 通过
- [x] 1.2 `proposal.md`：Why（含 2026-11-10 实测时间线与排除项）、What Changes、Impact——验证：三节齐备
- [x] 1.3 `tasks.md`：规格与实施分账——验证：本文件

## 2. 实施（批准后，另单执行）

- [x] 2.1 `task-engine.js`：`pausedBy` 进 `saveTasks` 白名单（`paused` 之后），`clientShape` 同步透出（converge 经 `listJobs` 判定，不透出则判据读不到），`loadTasks` 缺省按 `"fleet"` 回填并 dirty 落盘——验证：legacy 用例断言回填值并复查磁盘
- [x] 2.2 `cron.js`：`pauseJob(id, { by })` 默认 `"fleet"`（既有调用方不变），`server/routes/cron.js` 的 pause 路由传 `{ by: "operator" }`，`resumeJob` 清空 `pausedBy`——验证：显式 resume 后标记为 null 的用例
- [x] 2.3 `fleet-reconcile.js`：resume 分支前置判定 `(existing.pausedBy ?? "fleet") === "operator"` 时跳过并记 `respectedPause`，回执新增该字段——验证：两条既有 deepEqual 断言同步补 `respectedPause: []`
- [x] 2.4 回归测试 5 条（对应 spec 5 个 Scenario）：`test-fleet-core.mjs` 增 5 例，27/27 通过；**反向验证**：临时移除 reconcile 的 operator 判定 → 正好「converge 不撤销」「显式 resume 交还」两条转红，还原后 27/27
- [ ] 2.5 上产验证：暂停一个真实成员任务 → 触发一次成功目录变更 → 仍 `paused=true`，回执含 `respectedPause`（**需出片滚版后才可执行**，本轮未做）
