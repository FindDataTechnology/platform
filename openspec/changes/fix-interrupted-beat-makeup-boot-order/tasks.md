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

## 5. 上产状态（2026-11-15 17:5xZ）

- [x] 5.1 快照已出过一片（`0513455`，源 `5198db9a4` = 在役 `6cea849b1` + 本修），
  ccr digest `sha256:6d176983…`。**未滚**：出片期间另一会话把在役滚到 `sha-63dd8d7`
  （源 `e2f99c2ba`），此刻 bump 会退掉他们的「冷启握手自愈 + 池子认领门判自己的桥」。
- [x] 5.2 分支已迁到最新在役源 `e2f99c2ba` ⇒ `186548fdb`（已推），自证 7/7、
  `test-fleet-runs` 26/26。**下次滚动前要按新基重出一片**（`0513455` 已过期）。
- [ ] 5.3 等一个安静窗口：重出片 → relay → 四份核心清单同片
  （`platform` / `platform-demo` / `agent-runner-c` / `agent-runner-serving`，与上一片同集）
  → Argo → 实证日志出现 `[cron] N interrupted beat(s) → catch-up enqueued at boot`
  或 `not made up at boot (...)` 分解行。
