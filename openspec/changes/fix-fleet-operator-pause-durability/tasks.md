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
- [ ] 2.5 **待出片滚版后生产复验**：代码已于 `4c905602f` 上 `gitee/release/cell-session-persona`，但生产 pod 仍是旧片，`pausedBy` 语义尚未上线——本条在**镜像出片并滚版之后**才能执行，未滚版前不得勾选。三条具体复验步骤（每条都带判据，任一不满足即视为未通过）：

  - [ ] 2.5.1 **确认跑的是新片**（否则后面两步测的是旧代码）：用 `fd-build-snapshot` 从 `gitee/release/cell-session-persona`（真源 `4c905602f`）出 platform 镜像，镜像 sha 写进 `fd-infra-deploy/all-services/prod/platform.yaml` 并让 Argo `all-services-prod` 同步。判据：`kubectl -n fd-prod get deploy platform -o jsonpath='{...image}'` 为新 sha；pod `READY 2/2`；进 pod 后 `grep -c 'pausedBy' /app/cron.js` ≥ 2 且 `grep -c 'respectedPause' /app/server/fleet-reconcile.js` ≥ 2——**只认运行中容器里的文件，不认清单或构建日志**。

  - [ ] 2.5.2 **主人暂停在新增写入之后仍成立**：在 cell 内 `POST /api/cron/<真实成员任务id>/pause`（不要直改 `jobs.json`）。判据：`jobs.json` 里该任务 `paused=true` 且 `pausedBy="operator"`；随后等一次 `jobs.json` 的 mtime 变化（周期写者或一次成功的 catalog 变更引发的收敛），复查 `paused`/`pausedBy` **都不变**；该任务 `nextRun` 不被重新排入待触发。反例判据：若 `paused` 变回 false，或 `pausedBy` 变成 `"fleet"`/消失，本条失败。

  - [ ] 2.5.3 **交接边界：显式 resume 把决定权交回舰队**：对同一任务 `POST /api/cron/<id>/resume`。判据：`pausedBy` 变为 `null`、`status="scheduled"`；随后把舰队置 `paused` 并触发一次收敛 → 该任务被暂停且 `pausedBy="fleet"`（说明收敛重新接管）；把舰队置回 `active` 再收敛 → 任务恢复、`pausedBy` 为 `null`。三步都成立才算 2.5 通过；任何一步只需"看起来对"而拿不到上述字段值，记为未验证。
