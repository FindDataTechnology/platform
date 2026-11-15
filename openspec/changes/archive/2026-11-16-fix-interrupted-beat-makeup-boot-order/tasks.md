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
- [x] 4.3 **上产实证（2026-11-15 19:1xZ，`sha-27c244a`）**：启动日志先 4 条
  `not made up (deferred)`（载入前），再 `[cron] 4 interrupted beat(s) → catch-up enqueued
  at boot`，随后 4 次补跑全部 `ok turns=1`（90/86/131/108s）、报告正文写「补跑轮」；
  **不再出现裸 `not made up (no-task)`**（前两片上线前它才是唯一痕迹）。

## 5. 上产状态（2026-11-15 17:5xZ）

- [x] 5.1 快照已出过一片（`0513455`，源 `5198db9a4` = 在役 `6cea849b1` + 本修），
  ccr digest `sha256:6d176983…`。**未滚**：出片期间另一会话把在役滚到 `sha-63dd8d7`
  （源 `e2f99c2ba`），此刻 bump 会退掉他们的「冷启握手自愈 + 池子认领门判自己的桥」。
- [x] 5.2 分支已迁到最新在役源 `e2f99c2ba` ⇒ `186548fdb`（已推），自证 7/7、
  `test-fleet-runs` 26/26。**下次滚动前要按新基重出一片**（`0513455` 已过期）。
- [x] 5.3 **安静窗口已抓到并滚完（2026-11-15 19:1xZ）**：重出片 → relay OK →
  四份核心清单同片（`platform` / `platform-demo` / `agent-runner-c` /
  `agent-runner-serving`）→ Argo → 日志实证见 5.4。后续 supersede 判据经 `sha-34c63aa`
  出片、并由并行会话的合流片 `sha-af1fcb3` 覆盖上产，产线日志
  `not made up (superseded)` 与另一 cell 的 `catch-up enqueued at boot` **成对出现**。

- [x] 5.4 **上产完成（2026-11-15 19:1xZ，`sha-27c244a`）**，四份核心清单同片
  （`platform` / `platform-demo` / `agent-runner-c` / `agent-runner-serving`）。
  pod `platform-6b4449b865-kqngp` 启动日志逐层印证：
  - 载入前：`[fleet-runs] interrupted cron beat of run run_… not made up (deferred)` ×4
    ——**判决词从 `no-task` 变成 `deferred`**，这是本修法最直接的那条断言；
  - 载入后：`[cron] 4 interrupted beat(s) → catch-up enqueued at boot`（成功也留痕）；
  - 补跑真跑起来：`run_8d4d18e1c34f46b9a214` 11:13:08Z → 11:14:38Z `ok turns=1`、
    `run_881a34e6ce3f481f935f` `ok turns=1`，另外两个在串行链上排队；
  - 读面可分辨：最新报告正文写「常务岗**补跑轮**（…，补跑）」⇒ 不会被读成「那一轮正常跑过」；
  - 同片仍带前两片的能力：`[cron] recorded 2 interrupted execution turn event(s) at boot`；
  - 外网 `https://platform.finddatatech.cloud/api/config` 200。

## 6. 上产后补：不要补出一轮会被立刻覆盖的执行（2026-11-15 12:2xZ）

- [x] 6.1 上产实测发现一例真实浪费：`m_1792910486604_bbkafz` 的补跑 12:13:07 起跑、
  常规轮 12:17:28 起跑（同一岗位 261 秒内两遍，补跑报告 r29（补跑）当场被 r30 覆盖）。
- [x] 6.2 判据：`decideMakeupBeat` 增加 `superseded`——`nextRun - now <=
  PLATFORM_CRON_MAKEUP_SUPERSEDE_MIN`（缺省 10 分钟）就不补、不打标记。理由：补拍是为了
  「不因滚版丢节拍」，而节拍马上自己就来时它买不到任何东西。
- [x] 6.3 既有 `test-fleet-runs` 的夹具节拍从 `*/5 * * * *` 改为日频（五分钟节拍按设计
  一律 superseded，用它测 makeup 等于测不到），并另加一条钉住「高频节拍 ⇒ superseded」。
- [x] 6.4 自证：10/10（新增 superseded / 远处槽位仍 makeup / 环境变量可调三条）；
  突变摘掉该判据 ⇒ 1 红；全量回归 **760/760**。
