# Tasks

- [x] 1.1 `cron.js`：`makeUpInterruptedBeat({ fleetId, memberId, runId })` 在
  `!isEngineInitialized()` 时按 `runId` 挂起并返回 `"deferred"`；判定主体抽成
  `decideMakeupBeat`。验证=单测「未载入判 deferred」。
- [x] 1.2 `cron.js`：`drainPendingMakeups()` 逐条裁决并返回分档计数，非 makeup 的逐条 warn
  （带 runId 与判决词）。验证=单测「载入后 drain ⇒ makeup」「drain 幂等」。
- [x] 1.3 `server.js`：`onInterruptedRun` 透传 `runId`；`initCron` 之后调用 drain 并把
  makeup / 未补拍的分解打进日志（成功也留痕）。验证=下方 4.x 回归 + 上产日志两种行都要能看到。
- [x] 2.1 规格：本变更的 delta 已写（`agent-fleet-runs` ADDED），`openspec validate --strict` 通过。
- [x] 3.1 **撤回** `openspec/changes/catch-up-interrupted-beats`（前提错误：路径已存在，
  只是被本缺陷判死），理由写进本变更 proposal「边界」段。
- [x] 4.1 自证：新用例 7/7；有效突变（把延后改回旧行为）⇒ 2 红、恢复即绿。
- [x] 4.2 回归：`test-cron-*` + `test-fleet-*` + `test-user-questions*` 全绿（含既有
  `test-fleet-runs` 里三条 makeup 判决臂）。
- [ ] 4.3 上产：随后续片出片，实证日志出现 `[cron] N interrupted beat(s) → catch-up
  enqueued at boot`（或 `not made up at boot (...)` 分解行），且不再出现裸
  `[fleet-runs] … not made up (no-task)` 作为唯一痕迹。
