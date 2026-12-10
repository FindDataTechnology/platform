# Tasks

> 证据约定：`path:line` 指本 worktree `/Users/chengsishi/finddata/paas-facet-work`（分支 `integrate/facet-work`）；日期 2026-12-08。已勾项均带命令与真实输出；BLOCKED 项保持未勾并写解除条件。

## 1. 内核 work 路由骨架

- [x] 1.1 在 `paas/packages/facet-kernel/src/work.js` 建立路由导出面（任务 CRUD、`tick(now)`、执行器注册、证据求值入口），并在 `src/index.js` 暴露 `work` 与 `SUBSTRATE_ROUTES.work`；验证：`node scripts/self-check.mjs` 报告五路由齐全。
  - 证据：`packages/facet-kernel/src/work.js:791`（`createWorkEngine`：declare/get/list/transition/tick/complete/runNow/pause/resume/cancel/delete/summary）、`packages/facet-kernel/src/index.js:21`（`SUBSTRATE_ROUTES` 五条，`work` 在第 26 行）、`src/index.js:146`（`createKernel` 装配 `work` 引擎）。
  - 命令：`node packages/facet-kernel/scripts/self-check.mjs` → exit 0；`[ok] five routes present`，共 27 条 `[ok]`，末行 JSON `"self_check_ok": true`。
- [x] 1.2 把 `src/harness.js` 头注里「the host owns scheduling」改为「宿主提供执行器，调度在 work 路由」；验证：`grep -n "scheduling" src/harness.js` 不再出现宿主拥有调度的表述，self-check 通过。
  - 证据：`packages/facet-kernel/src/harness.js:3-8` 头注改为 “The host supplies executors ... SCHEDULING lives in the work route (`src/work.js`) — `tick(now)` is injected, the host does not own a second clock.”
  - 命令：`grep -n "scheduling" packages/facet-kernel/src/harness.js` → exit 1（无小写匹配）；self-check 27/27 通过。

## 2. Store 与租约

- [x] 2.1 定义 `src/work-store.js` 窄接口（任务、任务租约、tick 租约、证据、结算引用）并实现 `node:sqlite` 后端；验证：契约测试覆盖创建/读取/状态推进/崩溃后重开。
  - 证据：`packages/facet-kernel/src/work-store.js:29`（`WORK_STORE_BACKENDS` 三后端能力声明）、`:418`（`createWorkStore`）、租约 CAS 在 `acquireLease`；sqlite 用 `DatabaseSync`、`journal_mode=WAL`、`BEGIN IMMEDIATE`。
  - 命令：`node --test --test-concurrency=1 test/facet-work-store.test.mjs` → 7/7 pass；含 “sqlite: reopen keeps tasks and run records”。
- [x] 2.2 实现 JSONL 回退后端并跑同一套契约测试；验证：同一测试文件对两个后端各跑一遍通过。
  - 证据：`src/work-store.js` 的 `jsonl` 后端（append-only 事件 + 打开 replay + 尾行撕裂容忍）；`test/facet-work-store.test.mjs` 用 `for (const backend of ["sqlite","jsonl"])` 跑同一组契约。
  - 命令：同上 7/7 pass，两后端各 3 项 + memory/错误面。
- [x] 2.3 实现任务租约与 tick 租约的 CAS 语义（互斥单位=工作台、续约单调、超时可接管、过期可见）；验证：并发两个进程抢同一租约，只有一个成功，另一个收到结构化 `busy`。
  - 证据：`src/work-store.js` `acquireLease`（CAS + generation，冲突返回 `LEASE_BUSY` 带 holder）；`src/work.js:915` `executeDue` 以 `card.workbench ?? id` 为互斥单位。
  - 命令：`node --test ... test/facet-work-store.test.mjs` → “sqlite race: exactly one of two processes wins the same lease” pass；`test/facet-work-engine.test.mjs` → “working on the same workbench is refused as busy, not run twice” pass。
- [x] 2.4 用 `agent-run-ledger` 八态替换初版状态词，并写死闭集校验；验证：写入闭集外状态被结构化拒绝，错误里给出合法集合。
  - 证据：`src/work.js` `WORK_STATES` 八态闭集 + `TRANSITIONS` 表；`transition` 先判终态再判转移，错误码 `TERMINAL_STATE`/`ILLEGAL_TRANSITION` 并带 `legal`。
  - 命令：`node --test ... test/facet-work-engine.test.mjs` → “closed state set: transition rejects an unknown state and an illegal move” pass（断言错误含合法集合）。

## 3. 节奏与时钟

- [x] 3.1 实现节奏声明三种形式（cron 5 字段 + 显式 IANA `tz`、一次性绝对时刻、`every` 间隔 1–200 × 分钟/小时/天/周）与可选 `maxRuns`、错窗策略；6 字段/秒级/宏一律 fail closed；验证：单测覆盖合法与拒绝两类，拒绝信息给出合法形状。
  - 证据：`src/work.js:304` `parseCadence`；`test/facet-work-cadence.test.mjs` 覆盖三形式与拒绝（6 字段、`@daily`、缺 tz、坏 tz、epoch `at`、`every` 0/201、maxRuns+at、catchUpOnce 无 tolerance），拒绝对象带 `legal`。
  - 命令：`node --test ... test/facet-work-cadence.test.mjs` → 9/9 pass；DST 用例 “09:00 local keeps its wall time across DST” 与 “spring-forward gap is skipped, not shifted” pass。
- [x] 3.2 用存量 `paas` 作业的表达式、间隔规则、上限与补跑配置做兼容性对拍，逐条列出被拒表达式与转写建议；验证：对拍产出一份清单，条目数与存量作业数一致，无静默丢弃。
  - 证据：`scripts/facet-work-compat.mjs:38` `translateJob`、`:144` `compatReport`；报告落在 `openspec/changes/facet-work-route/notes/compat-jobs-2026-12-08.json`（快照 sha256 前 16 `c6bfafc87747b554`，7,416,164 bytes）。
  - 命令：`node scripts/facet-work-compat.mjs --jobs /tmp/jobs-snapshot-2026-12-08.json --out /tmp/facet-work-compat-2026-12-08.json` → `ok:true,total:752,schedule:450,accepted:450,excluded:302,rejected:0`；`acceptedForms {cron:51,every:349,at:50}`；`notes {tzDefaulted:51,anchorFromCreatedAt:0,catchupDeclared:51}`。
  - 命令：`node --test test/facet-work-compat.test.mjs` → 5/5 pass（synthetic 拒绝均带 reason/legal/suggestion，报告覆盖全部记录）。
- [x] 3.3 验证 `tick(now)` 的纯推进与重放：同一 `now` + 同一 store 状态得到同一触发集合；同一触发窗口重复推进只产生一次触发；验证：单测与一次手工重放。
  - 证据：`src/work.js:791` 引擎 `tick(now)` 只用传入 `now`；`test/facet-work-engine.test.mjs:58` “tick: same now + same store state yields the same trigger set (replay), then no duplicate” 用 JSONL 快照重开验证。
  - 命令：`node --test --test-concurrency=1 test/facet-work-engine.test.mjs` → 13/13 pass。
- [x] 3.4 验证 import 无副作用：只 import 包不调用 `tick` 时无定时器/无触发；验证：self-check 断言 + 进程内计时器计数为 0。
  - 证据：`test/facet-work-import-purity.test.mjs:15` 在 fresh child 进程 import 后断言 `timers=[]`、`routes=5`、`summary.routes.work=true`、HOME/FACET_ROOT 未创建 `.facet`。
  - 命令：`node --test ... test/facet-work-import-purity.test.mjs` → 1/1 pass（输出 `timers: []`）；self-check `[ok] import has no timers`。

## 4. 分派与执行器

- [x] 4.1 实现纯函数 `dispatch(requires, listingsSnapshot, allowed_harnesses)`：`unknown` 不计为 `present`，排序按核证分数降序、id 升序，无随机；验证：同一输入两次调用得到同一候选序列，第三方按同规则复算一致。
  - 证据：`src/work.js:474` `dispatch`；只收 `verified === "present"`，kind 限 persona/cluster/a2a/tool，排序 `score desc, id asc`。
  - 命令：`node --test ... test/facet-work-dispatch-evidence.test.mjs` → 7/7 pass（重复调用深等、unknown 排除、allowed 硬过滤、复算一致）。
- [x] 4.2 定义执行器契约（`kind: tool | harness`、能力声明、`execute(task, lease)` 交回证据草稿）；验证：缺方法的执行器在注册时即报错，不等到执行中。
  - 证据：`src/work.js` `assertExecutor`/`createExecutorRegistry`；`src/work.js:1103` `complete(id,{evidence})` 承接宿主延迟结算。
  - 命令：dispatch-evidence 测试 “executor registry rejects a candidate without execute at registration” pass。
- [x] 4.3 实现内置 `tool` 执行器（HTTP JSON-RPC 调已挂牌工具，零依赖 fetch）与 harness 执行器接线（复用 harness 路由 adapter）；验证：一台只有 tool 执行器的机器能跑通一条 tool 任务。
  - 证据：`src/work.js:636` `createToolExecutor`（`tools/call` + AbortController）、`:685` `createHarnessExecutor`（复用 harness registry）。
  - 命令（裸机链）：`/tmp/facet-bare/app` 只装 `@finddatatechnology/facet-kernel@0.2.0` tarball（`npm ls` 仅此一包），本地 JSON-RPC server 返回 `BARE-OK`；`node declare.mjs` 声明 at 任务，3s 后 `FACET_WORK_TOOL_ENDPOINT=... facet-kernel tick --once` → `triggers:1, settled:[{taskId:"bare-tool-task",state:"committed",verdict:"pass",executor:"local-tool"}]`。
- [x] 4.4 实现「无合规候选/无执行器」路径：任务以 `not_executed` + 原因结算、不阻塞队头、不补跑旧窗口；验证：删掉执行器注册后触发一条到期任务，读面显示 `not_executed` 与 `no_executor`。
  - 证据：`src/work.js:915` `executeDue` 先 `dispatch` 再 `settleNotExecuted`；`NOT_EXECUTED_REASONS` 含 `no_executor`。
  - 命令：engine 测试 “a due task with no executor settles not_executed and does not block the head” pass（断言 state/reason 且后续任务照常触发）。

## 5. 证据、结算与账

- [x] 5.1 实现证据包求值（确定性 kind 复用 `task-contract`，`llm-judged` 需注入判定器，`unknown` 不得折算 `pass`）；验证：三态用例各一，第三方用同一证据包复算得到同一结论。
  - 证据：`src/work.js:544` `evaluateEvidence`（outcome 优先级 `fail > unknown > pass`；无 judge 的 `llm-judged` → unknown；未知 kind → unknown）。
  - 命令：dispatch-evidence 测试 “evidence: pass / fail / unknown are distinct and recomputable” 与 “llm-judged without a judge stays unknown” pass。
- [x] 5.2 实现 `ledger.append(row)` 窄接口与本地默认账（字段即 `unified-call-ledger`），宿主可注入且不产生第二本账；验证：一次任务执行只落一行，注入宿主账时本地默认账不再重复写。
  - 证据：`src/work.js:842` `settleWithEvidence` 每次执行恰好一次 `ledgerSink.append`；注入 ledger 时用宿主 sink。
  - 命令：engine 测试 “one execution writes exactly one ledger row; an injected ledger suppresses the local one” pass（本地 `listRecords("ledger")` 为 0，宿主数组为 1）。

## 6. 驱动器与发布物

- [x] 6.1 增加 `bin/facet-kernel.mjs` 驱动 `tick(now)`（OS 定时器只存在于驱动器），`package.json` 暴露 `bin` 与 `./work` 导出；验证：`npx facet-kernel up` 在空用户根上启动、`SIGTERM` 干净退出。
  - 证据：`packages/facet-kernel/bin/facet-kernel.mjs:40` `runDriver`；`package.json` 有 `bin.facet-kernel` 与 `exports["./work"]`。
  - 命令：`node bin/facet-kernel.mjs up --root /tmp/facet-driver-root --interval-ms 500` → `{"event":"up",...,"backend":"sqlite"}`、两次 tick（`triggers:0`）、SIGTERM 后 `{"event":"stopped","signal":"SIGTERM"}`、exit 0；自动建 `work/work.sqlite`。
- [x] 6.2 更新 `README.md` 五路由表（work 行：宿主给执行器，内核给时钟与判定）与安装示例；验证：README 里的命令逐条可运行。
  - 证据：`packages/facet-kernel/README.md` 五路由表 + `createKernel`/`work.declare`/`tick`/driver 示例 + “single tick source / degrade open / unknown≠pass” 边界。
  - 命令：README 的 `node bin/facet-kernel.mjs tick --once` 与 `up` 均按 6.1 跑通；裸机安装示例按 7.1 跑通（tarball 路径替换 registry）。
- [x] 6.3 包体与依赖体检：确认零运行时依赖、`files` 含新文件、版本仍 `0.x`；验证：`npm pack --dry-run` 列表与设计一致。
  - 证据：`packages/facet-kernel/package.json` version `0.2.0`、`dependencies: {}`、`files` 含 `bin`；`exports` 含 `./work`、`./work-store`。
  - 命令：`npm pack --dry-run` → 12 files / package 30.8kB / unpacked 109.9kB，含 `bin/facet-kernel.mjs`、`src/work.js`、`src/work-store.js`。

## 7. 无壹座验收链（集成）

- [ ] 7.1 在屏蔽壹座域名与进程的机器上，从公开包安装 → 声明一条节奏 → 到点触发一条 tool 任务 → 落一行账 → 暂停/恢复；验证：全链一次跑通并留下命令与输出作为证据。
  - 状态：**BLOCKED（未勾）**。解除条件：`@finddatatechnology/facet-kernel@0.2.0` 发布到公开 registry 后，在干净机器按本项重跑并保留输出。
  - 已做（本地 tarball，非公开包）：`/tmp/facet-bare/app` 仅安装 `finddatatechnology-facet-kernel-0.2.0.tgz`；`node declare.mjs` 声明 at 任务（3s 后到期）；本地 JSON-RPC tool server；`facet-kernel tick --once` → `triggers:1`、`committed/pass`；`node readback.mjs` → `ledgerRows:1`（`id bare-tool-task:1`，`windowStart` 保留）、`pause:true → resume:false`、`nextAt` 前进 1h。证据文件：`notes/bare-machine-2026-12-08.txt`。
  - 未满足点：registry 仍只有 0.1.2（`npm view @finddatatechnology/facet-kernel version` → `0.1.2`），发布属 release 动作，不在本 lane 权限。
- [ ] 7.2 同一机器再挂壹座消费内核，对同一排期跑一个触发窗口；验证：只产生一条触发记录，无双时钟。
  - 状态：**BLOCKED（未勾）**。解除条件：`paas/openspec/changes/adopt-facet-work-route` 4.1 单 cell 灰度接入完成、宿主 driver 与内核同 space 后，用两个 tick 源对同一排期跑一个窗口。
  - 已做（内核级）：同 space 两个 engine 抢 tick 租约，第二个返回 `{busy:true,holder}`；engine 测试 “a second tick source in the same space is refused as busy with the holder” pass。宿主侧接入尚未开始。

## 8. 消费方收敛（跨仓）

- [ ] 8.1 抓取线 CronJob 保留为触发源，触发后创建/推进 work 路由任务；验证：一次 CronJob 触发只对应一个任务地址，任务状态可在内核读面查到。
  - 状态：**BLOCKED（未勾）**。解除条件：`industry-crawl-gitops` 仓在本机可用后，把 CronJob 处理器改为 `work.declare`/`runNow` 并做一次触发对账。
  - 检查命令：`ls /Users/chengsishi/finddata/industry-crawl-gitops` → `No such file or directory`（跨仓不在本地）。

## 9. 归属台账与文档

- [ ] 9.1 把 `fd-infra-deploy/tools/execution-module-attribution.json` 中 `lib/rhythm.js` 从 `undecided` 归为 `kernel` 并给理由；验证：`tools/check_execution_module_attribution.py` 通过。
  - 状态：**BLOCKED（未勾）**。解除条件：(a) `fd-infra-deploy` 当前有未解决的 merge 冲突（`UU` 多文件，分支 `lane-hi-reader-probes`），须由其 owner 处理并接收本次 patch；(b) 该仓基线还缺 `lib/subagent-metering.js`、`lib/zero-output-warn.js` 两条纯模块登记，`check_execution_module_attribution.py` 才可能整体绿。
  - 已做（scratch，未提交到别人的树）：`/tmp/attr-check/` 拷贝 checker + attribution，把 `lib/rhythm.js` 改为 `tier:"kernel"`、写明理由、`consumers:["cron.js","server/cron-runner.js"]`；`PAAS_REPO=<worktree> python3 check_execution_module_attribution.py --ref gitee/main` → 仅剩 `MISSING_IN_ATTRIBUTION: lib/subagent-metering.js`、`lib/zero-output-warn.js`，exit 1（既有欠账，非本次回归）。patch 原文见 `notes/attribution-rhythm-2026-12-08.md`。
- [x] 9.2 在 `kernel-host-consumption` 的归属数据声明里登记 work 路由（权威文件 + 宿主消费点或「尚未接入」）；验证：体检能读出五条路由且与包导出一致。
  - 证据：`packages/facet-kernel/source-of-truth.json:38-47`（`work` 条目：`impl`/`consumers:["scripts/facet-work-compat.mjs","lib/substrate-kernel.js"]`/`form:"local-source"`/未发布 note）；`lib/substrate-kernel.js:63` 第五条 `work` 健康路由（files `work.js`+`work-store.js`，check 验 8 态 + `parseCadence`），注释四→五。
  - 命令：`node scripts/check-kernel-consumption.mjs` → `✓ work: local-source (consumed via scripts/facet-work-compat.mjs)`（整体 exit 1 仅因既有 `economic` 为 own-implementation，与本次无关）；`node scripts/check-substrate-kernel-routes.mjs` → exit 0，五条路由均 `{ok:true,files:true,callable:true}`。
- [x] 9.3 `paas/CONTEXT.md` 的任务/工作节奏词条指回 work 路由（宿主只保留执行槽/驻留等运行时词）；验证：词条里不再把任务语义定义在平台侧。
  - 证据：`CONTEXT.md:169-185`：`工作节奏（Work Rhythm）` 明确“work 路由的任务信封（Run Card）与闭集八态；平台的任务引擎只是执行槽实现与读面映射，不定义任务语义”；`执行槽` 只保留运行时含义。

## 10. 集成检查

- [x] 10.1 `openspec validate facet-work-route --strict` 通过。
  - 命令：`cd /Users/chengsishi/finddata/openspec && openspec validate facet-work-route --strict` → `Change 'facet-work-route' is valid`，exit 0。
- [x] 10.2 跑受影响单测（内核包 + 导入器状态映射）并记录结果；全量仍交 CI。
  - 命令：`node --test --test-concurrency=1 test/facet-work-store.test.mjs test/facet-work-cadence.test.mjs test/facet-work-dispatch-evidence.test.mjs test/facet-work-engine.test.mjs test/facet-work-import-purity.test.mjs test/facet-work-compat.test.mjs` → **43 tests / 43 pass / 0 fail**（store 7、cadence 9、dispatch-evidence 7、engine 14、import-purity 1、compat 5）。
  - 命令：`node packages/facet-kernel/scripts/self-check.mjs` → 27/27 `[ok]`，`self_check_ok:true`；`node --test test/check-kernel-consumption.test.mjs` → 3/3 pass。
  - 导入器状态映射属 B（`adopt-facet-work-route`），随 B 补；本项内核侧部分完成。

## Workflow follow-up

- 壹座宿主迁移（`jobs.json` 导入、状态映射、单 cell 切换与回滚）、`fleet-reconcile` 的 cadence 收敛与 `task-flow` 的「实现而非权威」声明，由 `paas` 仓 change `adopt-facet-work-route` 的 tasks 承接；本变更 7.2「挂上壹座无双触发」依赖其完成。
- 归档后核对 `openspec/specs/substrate-kernel/spec.md` 与 `substrate-kernel-package/spec.md` 的 Purpose 段是否仍写「四条路由」；若 archive 不更新 Purpose，按项目规则用一次 purpose-only 维护变更修正，不直接手改 spec。
