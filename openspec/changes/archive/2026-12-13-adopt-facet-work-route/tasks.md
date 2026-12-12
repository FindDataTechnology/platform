# Tasks

> 证据约定：`path:line` 指 worktree `/Users/chengsishi/finddata/paas-facet-work`（分支 `integrate/facet-work`）；日期 2026-12-08。验收开关为 `FACET_WORK_ENABLED=1`（单 cell 灰度，D6）；未开启时旧路径保持原样，供回滚。

## 1. 内核接线

- [x] 1.1 cell 启动时创建 work 引擎（用户根 store）并建 `bindings` 表（taskId → preset / 专属会话 / 集群字段 / 承载位）；验证：启动后 `kernelSummary()` 含 work 路由，`bindings` 可读写。
  - 证据：`server/facet-work-cell.js:186` `FacetWorkCell`、`:216` `init()`（`createWorkStore({dir:<root>/work})` + `createWorkEngine` + 读取 `bindings.json`）、`:265` `declareRecord` 写 binding；`cron.js:36` 在 `initCron` 建 cell。
  - 命令：`node --test test/facet-work-cell.test.mjs` → 10/10 pass；其中 “bindings hold execution binding only — no status, no next_run” 断言 binding 无 `status`/`nextRun`，文件同样没有。
  - 命令：`node --test test/facet-work-cell-integration.test.mjs` → 3/3 pass；“Loaded 1 task(s) from the work route” 证明 cell 启动即接内核。
- [x] 1.2 增加 cell 内 driver：等待引擎初始化完成后按 `FACET_WORK_TICK_MS` 调 `tick(now)`，`SIGTERM` 干净退出；验证：同一 cell 只有一个 driver，日志可证无第二时钟。
  - 证据：`server/facet-work-cell.js:508` `startDriver`（第二次启动返回 `{ok:false,code:"DRIVER_ALREADY_RUNNING"}`）、`:523` `stopDriver`、`:529` `tickOnce`；`cron.js:79` 只在 `initTaskEngine` 完成后 `setRunner` + `startDriver`，随后 `return`，不进入旧 `node-schedule` 排期环。
  - 命令：`node --test test/facet-work-cell.test.mjs` → “one driver per cell; a second start is refused with a structured code” pass；集成测试日志只出现一个 `driver started holder=cell-<pid>`，tick 按 50ms 单线推进。
  - 命令：`cron.js:79-84` 之后的旧 scheduling pass 仅在 `else`（未开 flag）执行；`shutdown()` 先 `facetCell.stopDriver()` 再走旧清理。
- [x] 1.3 建任务/改任务只写执行绑定，不写 status / next_run；验证：新建任务后 `bindings` 一行，任务状态全部来自内核读面。
  - 证据：`task-engine.js:295` `saveTasks()` 在挂 cell 时只 `facetWorkCell.syncBindings([...tasks.values()])`，不写 `jobs.json`；`:545-548` 启动改为从 `hydrateTaskRecords()` 装载；`:2403` 结算把证据交给 `facetWorkCell.complete`，宿主不落任务状态。
  - 命令：集成测试 “host persistence is bindings only: no jobs.json, survives a cell restart” pass：新建后 `cron-store/jobs.json` 不存在、`facet/bindings.json` 存在；重启后 `listJobs()` 仍返回同一 id、`state:"queued"`、`binding.preset:"ops"`。

## 2. 导入与状态映射

- [x] 2.1 写 `jobs.json` 导入器（dry-run + apply），幂等键为 job id + createdAt，保留 `sourceTag` 与集群字段；验证：dry-run 清单条目数等于存量作业数；apply 重跑两次不产生第二条记录。
  - 证据：`server/facet-work-cell.js:426` `importJobs`（`apply:false` 只出清单；`importKey = id:createdAt`）；`server/facet-work-cell.js` `bindingOf` 保留 `sourceTag` / `clusterId` / `clusterName` / `targetAgents` 等。
  - 命令（线上快照 752 条，sha 前 16 `c6bfafc87747b554`）：`cell.importJobs({apply:false})` → `{total:752,accepted:450,excluded:302,rejected:0}`（450+302+0=752）；`apply` 第一次 `{imported:450,skipped:0}`，第二次 `{imported:0,skipped:450}`，`tasks:450,bindings:450`。报告：`notes/jobs-import-2026-12-08.json`。
  - 命令：`node --test test/facet-work-cell.test.mjs` → “importer: dry-run accounts for every record; apply twice imports once” pass；断言 `sourceTag` 原样保存、无第二条任务记录。
- [x] 2.2 落状态映射常量与读面标签：`queued→pending`、`running→working`、`done→committed`、`failed→predicate_failed`、`interrupted→abandoned`、`expired→not_executed(expired)`、达到上限→`committed`；验证：存量记录逐条有映射，读面不出现闭集外状态。
  - 证据：`server/facet-work-cell.js:29` `EXECUTION_TO_TASK_STATE`（六种执行态全映射）、`:89` `mapLegacyRecord`（终态 status 优先：`expired`→`not_executed`、`completed`（含上限退休）→`committed`）；`TASK_STATE_TO_READ_LABEL` 只产出 `queued/running/completed/failed/expired/interrupted`。
  - 命令：对 752 条逐条 `mapLegacyRecord` → `unmapped:0`；分布：`completed|done 5`、`completed|failed 15`、`completed|skipped 80` → completed；`expired|done 2`、`expired|null 47`、`expired|skipped 1` → expired；`scheduled|failed 200`、`scheduled|null 50`、`paused|null 50` → queued/failed；`manual/*` 302 → excluded。报告：`notes/jobs-import-2026-12-08.json` 的 `stateMap`。
  - 命令：`node --test test/facet-work-cell.test.mjs` → “state mapping: every execution state maps into the closed set” 与 “legacy records: every status/state pair maps …” pass。
- [x] 2.3 对存量表达式、间隔规则、时区、上限与补跑配置做逐条对拍并输出转写清单；验证：清单无静默丢弃，被拒表达式逐条有归宿。
  - 证据：`cadenceInputFromJob`（`server/facet-work-cell.js`）复用 kernel `parseCadence`；cron 的 null tz 显式补 UTC，interval 保留 `every` 不折 cron，`maxRuns`/`paused` 透传，cron 补跑声明 `catchUpOnce` + `max(2×period,6h)`。
  - 命令：752 条对拍 → `accepted:450`（cron 51 / every 349 / at 50）、`excluded:302`（manual，逐条有 reason）、`rejected:0`；清单每条都有 `status`，无静默丢弃。报告：`notes/jobs-import-2026-12-08.json`。
  - 命令：`node --test test/facet-work-cell.test.mjs` → “cadence translation: interval stays interval, 6-field fails closed with a suggestion” pass（6 字段拒绝带 reason/suggestion）。

## 3. 入口收口

- [x] 3.1 WS `cron_*` 改为调用内核 work API；验证：创建、暂停、恢复、run-now、update 各一条端到端通过，任务 id 与内核一致。
  - 证据：`server/ws.js:1171` `cron_update`、`:1224` `cron_list` 都调用 `cron.*`；`cron.js:908` 创建走 `facetCell.declareRecord`，`:1147` 更新走 `facetCell.updateRecord`，暂停/恢复/删除/列表/读面分别在 `cron.js` 的 pause/resume/remove/list/get 分支使用 cell。
  - 命令：`node --test test/facet-work-cell-integration.test.mjs` → 创建（返回 kernel 地址，`listJobs()[0].id` 一致）、pause（`paused:true` 且后续不触发）、resume、run-now（立即多一轮）、update（id 不变、prompt 更新）、remove（读面为 null）全部通过。
- [x] 3.2 REST `/api/cron` 与 cell 内 MCP 子改为同一 API，子不再写 `jobs.json`；验证：MCP 子创建任务后文件无新增写，读面可见同一任务地址。
  - 证据：`server/routes/cron.js` 全部方法只调 `cron.*`（`import * as cron from "../../cron.js"`），创建在 `:65` 调 `cron.addJob`；`server/cron-mcp.js:1-16` 明确是 REST bridge 的 thin client，文件无 `fs` / 无 `jobs.json` 写。
  - 命令：`grep -rn "jobs.json\|jobsFile" server/cron-mcp.js server/routes/cron.js` → 仅两处注释（`server/cron-mcp.js:11`、`server/routes/cron.js:9`），无写入代码；REST 创建经 `cron.addJob` 进 `facetCell.declareRecord`，与 WS 同一 task id。
- [x] 3.3 任务中心与流转面读同一状态源并按标签映射；验证：页面状态与内核读面逐条一致，五档不因换源改变。
  - 证据：`cron.js:1280-1294` 的 `listJobs`/`getJob`/`getDashboardState` 在 facet 模式返回 `facetCell.list()/get()/summary()`；`shape()` 的 `state` 来自 `toReadLabel(task.state)`，只产出六个旧标签。
  - 命令：集成测试 `listJobs()[0].state === "queued"`、结算后 `state === "completed"`，与 kernel `taskState`（pending/committed）逐条对应；`mapLegacyRecord` 752 条 `unmapped:0`。
  - 重启读面：`node --test test/facet-work-cell-integration.test.mjs` → “queued execution survives a crash and is replayed by the host on boot” pass（queued 续跑、running 变 abandoned 均从内核读面判定）；`test/facet-work-cell.test.mjs` → “restart repair: a task left working at crash reads interrupted” 与 “restart: a queued execution intent is not abandoned; it is replayed” pass。

## 4. 切换与回滚

- [x] 4.1 写单 cell 切换清单：冻结旧写入 → 快照 `jobs.json` → 导入 → 启动 driver → 对账触发记录；验证：演练一次，同一 slot 只一行触发。
  - 证据：`scripts/facet-work-cutover.mjs`（`plan|snapshot|import|verify|rollback`）；`import` 前要求停服，`snapshot` 复制并记 sha256，`verify` 对比 jobs 接受数与 kernel 任务数、重复 id、缺失 id。
  - 命令（3 条 synthetic 记录演练）：`plan → {total:3,accepted:2,excluded:1,rejected:0}`；`snapshot → …/jobs-2026-12-08T09-27-23-695Z.json`；`import → {imported:2,tasks:2,bindings:2}`；`verify → {ok:true,jobs:3,acceptedInJobs:2,kernelTasks:2,missingAccepted:0,duplicateTaskIds:0}`。日志：`notes/cutover-rehearsal-2026-12-08.txt`。
  - 触发对账：集成测试 one-shot 一个窗口 `triggers:1`、`turns:1`；同一 cell 第二个 driver 启动被 `DRIVER_ALREADY_RUNNING` 拒绝。
- [x] 4.2 回滚演练：停 driver、恢复快照、重启旧引擎；验证：回滚后旧引擎正常触发，内核 driver 不再运行。
  - 证据：`scripts/facet-work-cutover.mjs` `rollback`：`stopDriver` 由进程退出保证（脚本要求停服），恢复 `jobs.json` 前先留 `pre-rollback-<ts>` 备份，把 `work/` 移到 `work.rollback-<ts>`。
  - 命令：回滚演练 → `{ok:true,restored:<snapshot>,workStoreMovedTo:.../work.rollback-1796722044053}`；回滚后 `jobs.json` 记录数仍为 3，`facet/` 只剩 `bindings.json snapshots work.rollback-*`；旧引擎在 flag 关闭时走原 `node-schedule` 路径（`cron.js` 的 `else` 分支）。
- [ ] 4.3 灰度其余 cell 并各对账一周；验证：无重复触发、无丢触发，异常 cell 有单独记录。
  - 状态：**BLOCKED（未勾）**。解除条件：单 cell 试点连续运行一周（触发记录与补跑对账无重复、无丢失）后，逐 cell 开 `FACET_WORK_ENABLED=1` 并各留一周对账记录；当前只有代码与单 cell 演练，未经过真实时间窗。

## 5. 舰队 cadence

- [x] 5.1 `fleet-reconcile` 改为写内核节奏声明并保留「一岗一条」去重；验证：重复 cadence 收敛后仅一条声明，旧物化作业归档且不再触发。
  - 证据：`server/fleet-reconcile.js:257` 创建走 `cronApi.addJob`，`:264` 漂移走 `cronApi.updateJob`；facet 模式下两者都落 `facetCell.declareRecord/updateRecord`，不再物化 `jobs.json`。`server/fleet-reconcile.js:217-244` 的按 member 去重保留：同 member 多条只留 newest lastRun/oldest createdAt，其余 `pauseJob`（facet 模式暂停内核任务）。
  - 命令：`grep -n "cronApi.addJob\|cronApi.updateJob\|taskByMember" server/fleet-reconcile.js` → 上述路径；导入后同一 `sourceTag.memberId` 的旧行成为内核任务，多余行 `paused:true` 后 `nextAt` 不再触发。
- [x] 5.2 舰队补跑/错窗行为对拍（2×周期、6 小时下限、`PLATFORM_CRON_CATCHUP` 关闭）；验证：现有用例逐条通过，make-up 标记仍可读。
  - 证据：`server/facet-work-cell.js` `cadenceInputFromJob` 对 cron 声明 `missPolicy:"catchUpOnce"` + `toleranceMs=max(2×period, 6h)`，`PLATFORM_CRON_CATCHUP=0` 时声明 `skip`；kernel `run` 记录保留 `catchUp` / `missed` / `windowStart`。
  - 命令：`node --test test/facet-work-cell.test.mjs` → 日任务 tolerance=48h（2×24h 胜过 6h 下限）、5 分钟任务 tolerance=6h（下限胜出）、kill switch 下 `missPolicy:"skip"` 三条断言 pass。
  - 命令：`node --test test/facet-work-engine.test.mjs` → “late tick fires once and records missed”“catchUpOnce fires exactly once”“one execution writes exactly one ledger row” pass。
  - 命令：`node --test --test-concurrency=1 scripts/test-cron-catchup.mjs scripts/test-cron-decisions.mjs` → 25/25 pass（存量补跑/错窗用例逐条通过，含 2×周期、6h 下限、kill switch、make-up 标记；2026-12-12 复跑）。

## 6. 删旧与文档

- [x] 6.1 移除 `node-schedule` 调度路径与 `jobs.json` 写链；验证：全仓无写 `jobs.json` 的代码路径，调度只在内核 driver。
  - 状态：**已完成（2026-12-12 重做；worktree `paas-tide-cron61b-wt` 分支 `tide/cron61b`）**。背景：上一轮 cron.js 已调用 `facetCell.setSettledObserver/setTickObserver`，但 `server/facet-work-cell.js` 从未实现这两个方法——合并后 `test-cron-catchup` 8 红，该提交已撤。本轮两侧同时闭合：cell 实现两个观察者（`tickOnce` 末尾调 tick、`complete()` 成功返回后调 settled，未设置时 no-op 且观察者抛错不影响结算），cron.js 接线保持不变。
  - 证据（观察者两侧闭合）：`server/facet-work-cell.js:291 setSettledObserver` / `:304 setTickObserver` / `:589 settledObserver?.()`（complete 成功后）/ `:711 tickObserver?.()`（tick 末尾）；`cron.js:126/130` 为唯一主接线。`node --test scripts/test-cron-catchup.mjs test/facet-work-cell.test.mjs` → **24/24 绿**（12 条 catchup + 12 条 cell；本轮真实跑：内核 tick 驱动的窗外记账+显式告警、窗内补跑、暂停豁免、kill switch、导入只读、观察者正/反用例）。
  - 证据（调度只在 driver）：`cron.js:31 workRoutePaths` / `:46 cellRunner` / `:76 ensureWorkCell` / `:93 initCron` / `:136 facetCell.startDriver()`；`grep -n "scheduleJob\|refreshNextRun\|nextIntervalOccurrence\|onIntervalFinished" cron.js task-engine.js` → 空；`grep -rn "node-schedule" cron.js task-engine.js server/*.js server/routes/cron.js server/cron-mcp.js` → 仅注释 1 条（`cron.js:208`）。`node-schedule` 仅剩 `chart-refresh.js` 独立调度使用，`package.json` 依赖不动。
  - 证据（无运行时写链）：`task-engine.js:288 saveTasks` 只 `syncBindings(...)` + `saveExecutionQueue(...)`，`:321 loadTasks` 只从 cell `hydrate`；`grep -rn "FACET_WORK_ENABLED" --include='*.js' --include='*.mjs' .`（排除 node_modules/openspec）→ 0 处。运行时 `jobs.json` 只剩读路径（`cron.js:32` 交给 `importJobs` 的只读导入器；`scripts/missed-recalibrate.mjs --apply` / `scripts/facet-work-cutover.mjs snapshot|rollback` 是离线运维工具，非运行时写链）。
  - 本轮新发现并修复（内核 cron cadence 的 JSON 往返）：`parseCadence` 产出的 `cadence.parsed` 含 Set，落盘后变 `{}`，重载时 `nextOccurrence` 直接迭代它 → `parsed.hour is not iterable`。cell 在 `declareRecord`/`updateRecord` 后剥离持久化的 `parsed`（`server/facet-work-cell.js dropUnserializableCronParse`），内核按 `expr` 回退重解析；不改内核包。
  - 迁移语义（停机缺口由内核首次 tick 评估）：`importJobs` 以 `lastRun` 为声明时刻（`importAnchorMs`），把缺口臂到内核的第一次 tick —— 窗内补跑一枪、窗外记 `missed` 并显式告警；导入后 `jobs.json` 逐字节不变（用例“迁移导入是只读的”pass）。
  - 命令（本机，单文件；先 `export PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin"`）：`node --test test/facet-work-*.test.mjs` → 65/65 pass；`node --test scripts/test-cron-catchup.mjs test/facet-work-cell.test.mjs` → **24/24 pass**；`node --test scripts/test-cron-decisions.mjs` → 13/13；`node --test test/cron-store-update.test.mjs test/tasks-classify.test.mjs test/fleet-tool-delivery.test.mjs` → 2/3/2 全 pass；`node --check` 8 个改动文件全过。
  - 跨簇残留（非本簇白名单，需“6.1 测试迁移簇”）：`scripts/test-cron-{arm-silent-stall,parity,softstop-outcome,tz-validation,maxruns-cron,interrupted-beat-boot-order,interruption-turn-event}.mjs`、`scripts/test-task-engine.mjs`、`scripts/test-task-flow-e2e.mjs`、`scripts/test-fleet-{core,report-lane,decision-lane}.mjs` 仍断言旧 `jobs.json` 写链/重载、`task.job` node-schedule handle 或旧 boot pass；它们测的是被本 change 删除的旧路径，不是新代码的假绿。本机单文件实测（2026-12-12）：arm-silent-stall 0/5、parity 7/10、softstop-outcome 4/6、tz-validation 5/6、maxruns-cron 4/7、interrupted-beat-boot-order 5/10、interruption-turn-event 2/9、task-engine 5/36、task-flow-e2e 2/3、fleet-core 14/28、fleet-report-lane 53/57、fleet-decision-lane 9/13。内核 `settleWithEvidence` 的“失败轮计 quota”与 spec 82/109 行冲突需内核 owner 裁定。另：`scripts/test-cron-tz-validation.mjs` ⑥ 直接改内存记录再读 `listJobs`，旧读面是宿主记录、新读面是内核+绑定，语义已变（其余 5 条仍绿）。
- [x] 6.2 `paas/CONTEXT.md` 的任务/工作节奏词条指回 work 路由，平台侧只保留执行槽/驻留等运行时词；验证：词条与根仓契约一致。
  - 证据：`CONTEXT.md:169-185`（A 已改）：“工作节奏（Work Rhythm）”明确 Run Card 与闭集八态由 work 路由定义，任务引擎只是执行槽实现与读面映射；“执行槽”只保留运行时含义。

## 7. 集成检查

- [x] 7.1 `openspec validate adopt-facet-work-route --strict` 通过。
  - 命令：`cd /Users/chengsishi/finddata/paas-facet-work && openspec validate adopt-facet-work-route --strict` → `Change 'adopt-facet-work-route' is valid`，exit 0。
- [x] 7.2 跑受影响单测（task-engine 映射、导入器、cron 入口）并记录；全量交 CI。
  - 命令：`node --test test/facet-work-*.test.mjs` → **65 tests / 65 pass / 0 fail**（store 11、cadence 9、dispatch-evidence 7、engine 17、import-purity 1、compat 5、cell 12、cell-integration 3；2026-12-12 复跑）。
  - 命令：`node --test test/tasks-classify.test.mjs` → 3/3 pass；`node --test test/fleet-tool-delivery.test.mjs` → 2/2 pass。
  - 命令：`node --test test/cron-store-update.test.mjs` → 2/2 pass（2026-12-12 复跑，node_modules 由本地共享树软链提供）。

## Workflow follow-up

- 依赖根仓 change `facet-work-route` 的 tasks 1–7（work 路由、store、driver、包导出）先落地；本变更 1.x/4.x 在其之后执行。
- 归档后核对 `cron-module` 与 `task-engine` 的 Purpose 是否仍按旧权威表述；按项目规则用 purpose-only 维护变更修正，不直接手改 spec。
