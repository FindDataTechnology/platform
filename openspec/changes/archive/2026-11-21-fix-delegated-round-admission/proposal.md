## Why

2026-11-12 实测（cell `1da519d4c1c0bf89`，`TASK_WORKER_MAX=2`）：幕僚长 `delegate_task` 派出的轮
在它那一回合里**始终收不到回执**。查下来不是一个原因，是三个叠着：

1. **委托轮被记成"定时轮"**。`server/routes/delegation.js` 建 manual 轮时只传
   prompt/persona/sessionTitle/initiator/initiatorPreset —— 不传 `humanPriority`。落库因此是
   `queuedBy=cadence`、`humanPriority=false`：**"人让上级派下去的一轮"在每个准入/优先闸眼里
   都长得像一发定时轮**。池的 `scheduleNext()` 每开一个槽取队头第一条可派的，委托轮因此排在
   cadence 后面；满负荷时唯一能越过 cap 的通道（`human && !humanExtraOut` 的额外席位）也对它关着。
   **实测代价是 27 / 30 分钟**：`5ejt8v` 09:40:55 入队 → 10:07:58 才开跑，`81h3pi` → 10:10:58
   （两条最终都 `done`、success）。**注意口径**：不是"永不执行"，是"被压半小时"——而幕僚长的回合
   只有 3–8 分钟，所以从回合内部看永远是"没回执"。
2. **回执没有落点**。回执由聚合器注回**发起会话的下一回合**（`fleets.js` 的 note 原文：
   "async — the summary arrives in the dispatching post's next turn"）。幕僚长没有 cadence，
   也就没有"下一回合"，于是回执生成后没人念出来。**这条不在本 change 修**（要给它一条 cadence），
   但必须记下来，否则会一直误判成"队列坏了"。
3. **同一身份两种拼法**。目录/预设 API 的 id 是 `user.preset-7`（点号），运行期 roster 目录名只允许
   `[a-z0-9-]`，真能解析的是 `user-preset-7`（见 `dsh-profile.js:rosterPresetId` 的注释）。
   集群派发那条路折过（`fleets.js` 用 `rosterPresetId(target.targetId)`），**`delegate_task` 这条没折**：
   模型按名册原样传点号形式时，落库 `preset=user.preset-7`、执行期 `Unknown agent preset: user.preset-7`
   （实测 `task_1794475327486_gg928n`，盘上 `last.error` 原文）。

另有一条**可观测性**缺陷：`queueHealth()` 的 in-chain 集合只认 `pendingExecutions` + `inFlightExecutionId`，
看不见池的 `waiting`（`server/worker-slots.js:600-605` 的注释就是这件事）。于是
`orphaned > 0 → degraded → /api/ready 503`——**cell 在正常干活，探针却长期报不可用**；
而清扫又因 `claims()` 跳过它们、不会自愈。滚一版后读同一 cell 是 `orphaned:0 / degraded:false`，
说明那 11 条是**该 pod 生命期内的**投影残留，但机制仍然是错的。

## What Changes

- **委托轮按人触发登记**（`agent-delegation-tools`）：`POST /api/delegation/tasks` 的 persona 与 a2a
  两条创建路径 SHALL 以 `humanPriority: true` 建轮，与主人的 `execute-now` 同一档。
- **入口折成运行期 roster id**（`agent-delegation-tools`）：persona 目标 SHALL 经
  `rosterPresetId()` 归一后再落库，自派判定与 facade 名单比对 SHALL 在归一后比较。
- **池认领计入在链判定**（`cell-execution-queue`）：`queueHealth()` SHALL 把已由池认领
  （`slotDispatcherFn.claims(id)`）的任务视为在链上，SHALL NOT 计为孤悬；
  同时 SHALL 保留对真孤悬的点破——判据必须能双向。
- **容量另算，不在本 change 的代码里**：2 槽跑 4+ 个舰队的分钟级 cadence 是硬事实。把
  `TASK_WORKER_MAX` 提到 ≥3（GitOps 清单 `fd-infra-deploy/all-services/prod/platform.yaml`，
  清单自己写着"单个 worker ≈ 137–200MB"）或放宽四个 cadence 的周期，是**部署决定**，
  记在 tasks.md 待定项，由主人拍板，不夹带在同一笔代码改动里。

## Non-goals

- 不改 `carrier`（`worker` 载体挂成员私有 patch，读到的是 `d/<fleetId>`，而书记读的进度页不在那个根下，
  一改载体书记立刻读不到进度页——这条已在 `add-personal-staff-fleet` 3c.2 记过，别再"优化"回去）。
- 不给委托轮补 `origin.fleet`（`sourceTag`）。该路由手上没有成员归属，硬凑会造出假归因；
  按舰队计账是 `add-fleet-edge-context` 的后续，不在本 change 里顺手做。
- **不给幕僚长加 cadence**（回执落点问题）。那属于 `add-personal-staff-fleet` 的编排决定，
  不在本 change 里顺手加：加一条 cadence 会改变它的耗用与报数节奏，得单独定。
- 不改 `QUEUE_HUMAN_PRIORITY` 的默认值。`humanPriority` 走的是"额外席位"那条路（`human && !humanExtraOut`），
  **不需要**开这个 env；它只影响 waiting 内部的挑选次序。
- 不动老化/顶替策略。

## Impact

- 代码：`server/routes/delegation.js`（两处 `createManualTask` 调用加一个字段）、
  `task-engine.js`（`queueHealth()` 的在链判定加一路来源）。
- 行为：满负荷时委托轮会额外开一个 worker（约 65–77 Mi）；同一时刻只有一个额外席位，
  第二条委托轮排在它后面（可接受：委托轮本来就是"稍后回执"）。健康面不再因池内等待假报降级。
- 回滚：去掉 `humanPriority: true` 即回到旧行为；`queueHealth` 那一路是纯粹的可观测性修正，回滚无副作用。
- 部署：需要出片 + 滚动。**未出片前本 change 不生效**，也不改变线上任何现状。
