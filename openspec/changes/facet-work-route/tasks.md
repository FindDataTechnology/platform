# Tasks

> 证据约定：`path:line` 均指**本** worktree `/Users/chengsishi/finddata/paas-tide-consume2-wt`（分支 `tide/consume2`，HEAD `f06b96478a275ddccdbb38e4c27b0d41ebe22422`，本任务书写基线 `67c5e380`），日期 **2026-12-10**。旧版（2026-12-08）指向另一个 worktree `paas-facet-work` 与 `paas/packages/facet-kernel/...` 路径，本 tree 没有那些路径，故按本 tree 重写。
> 运行时：本机默认 `node` 是 v20.20.2（无 `node:sqlite`），内核命令统一用 `/opt/homebrew/opt/node@22/bin/node`（v22.23.5）；CI 用 Node 25，sqlite 用例在 CI 真跑。
> 已勾项均带命令与真实输出；BLOCKED 项保持未勾并写解除条件。全量门表见 `notes/verification-2026-12-10.md`。
> `notes/` 里 2026-12-08 那批（`bare-machine-2026-12-08.txt`、`compat-jobs-2026-12-08.json`、`attribution-rhythm-2026-12-08.md`、`substrate-routes-2026-12-08.json`）属于旧 worktree，**不是**本 tree 的证据，引用一律用 2026-12-10 的新件。

## 1. 内核 work 路由骨架

- [x] 1.1 在 `packages/facet-kernel/src/work.js` 建立路由导出面（任务 CRUD、`tick(now)`、执行器注册、证据求值入口），并在 `src/index.js` 暴露 `work` 与 `SUBSTRATE_ROUTES.work`；验证：`node scripts/self-check.mjs` 报告五路由齐全。
  - 证据：`packages/facet-kernel/src/work.js:913`（`createWorkEngine`，方法 `declare:1233`/`transition:1299`/`tick:1305`/`runNow:1320`/`complete:1330`/`pause:1355`/`resume:1364`/`cancel:1376`/`delete:1386`/`ledger:1394`/`runs:1398`/`summary:1402`）、`src/index.js:42`（`SUBSTRATE_ROUTES.work`）、`:52`（`KERNEL_ROUTE_SEAMS` 五 seam）、`:222`（`createKernel().work`）。
  - 命令：`node packages/facet-kernel/scripts/self-check.mjs` → exit 0，32 × `[ok]`，末行 `"self_check_ok": true`。
- [x] 1.2 把 `src/harness.js` 头注里「the host owns scheduling」改为「宿主提供执行器，调度在 work 路由」；验证：`grep -n "host owns" src/harness.js` 无匹配，self-check 通过。
  - 证据：`packages/facet-kernel/src/harness.js:5-9` 现为 “…the host supplies EXECUTORS … SCHEDULING lives in the work route (`src/work.js`): `tick(now)` is injected by a driver, and the host does not own a second clock.”
  - 命令：`grep -n "the host owns scheduling\|host owns" packages/facet-kernel/src/harness.js` → 无输出，exit 1；`grep -n "SCHEDULING" …` → `6:...SCHEDULING lives in the work route`。

## 2. Store 与租约

- [x] 2.1 定义 `src/work-store.js` 窄接口（任务、任务租约、tick 租约、证据、结算引用）并实现 `node:sqlite` 后端；验证：契约测试覆盖创建/读取/状态推进/崩溃后重开。
  - 证据：`packages/facet-kernel/src/work-store.js:31`（`WORK_STORE_BACKENDS` 声明各后端能力）、`:340`（`createSqliteBackend`：`DatabaseSync` + `journal_mode=WAL` + `BEGIN IMMEDIATE`）、`:445`（`acquireLease`）、`:534`（`createWorkStore`）。
  - 命令：`node --test --test-concurrency=1 test/facet-work-store.test.mjs` → 15 tests / 14 pass / 1 skip / 0 fail；含 `sqlite: reopen keeps tasks and run records` 与跨进程 `sqlite race: exactly one of two processes wins the same lease`。
- [x] 2.2 实现 JSONL 回退后端并跑同一套契约测试；验证：同一测试文件对两个后端各跑一遍通过。
  - 证据：`src/work-store.js:205`（`createJsonl`：append-only 事件 + 打开时 replay + 尾行撕裂容忍 + 中间坏行报 `STORE_CORRUPT`）；`test/facet-work-store.test.mjs:47/66/83/110` 用 `for (const backend of ["sqlite","jsonl"])` 对两个后端跑同一组契约。
  - 命令：同上 → `jsonl: a torn tail line is dropped, earlier records survive`、`a corrupt middle line is named, not papered over` 均 pass；Node 20 下（无 sqlite）11 tests / 10 pass / 1 skip / 0 fail。
- [x] 2.3 实现任务租约与 tick 租约的 CAS 语义（互斥单位=工作台、续约单调、超时可接管、过期可见）；验证：并发两个进程抢同一租约，只有一个成功，另一个收到结构化 `busy`。
  - 证据：`src/work-store.js` 三后端各自的 `acquireLease`（`memory:154` / `jsonl:289` / `sqlite:445`，generation 单调，冲突 `LEASE_BUSY` 带 holder/expiresAt）；`src/work.js:1110` 以 `card.workbench ?? id` 为互斥单位取租约。
  - 命令：`test/facet-work-store.test.mjs` → “sqlite race … two processes wins the same lease” pass（`WON` / `BUSY:proc-a`）；`test/facet-work-engine.test.mjs:131` → “working on the same workbench is refused as busy, not run twice” pass。
- [x] 2.4 用 `agent-run-ledger` 八态替换初版状态词，并写死闭集校验；验证：写入闭集外状态被结构化拒绝，错误里给出合法集合。
  - 证据：`src/work.js:30`（`WORK_STATES` 八态）、`:42`（`TERMINAL_STATES`）、`:45`（`TRANSITIONS`）、`:61`（`HOST_STATE_MAP` 四态映射）、`:75`（`NOT_EXECUTED_REASONS`）。
  - 命令：`test/facet-work-engine.test.mjs:119` → “closed state set: unknown state and illegal move are refused with the legal list” pass（断言 `legal` 数组）。

## 3. 节奏与时钟

- [x] 3.1 实现节奏声明三种形式（cron 5 字段 + 显式 IANA `tz`、一次性绝对时刻、`every` 间隔 1–200 × 分钟/小时/天/周）与可选 `maxRuns`、错窗策略；6 字段/秒级/宏一律 fail closed；验证：单测覆盖合法与拒绝两类，拒绝信息给出合法形状。
  - 证据：`src/work.js:315` `parseCadence`；`test/facet-work-cadence.test.mjs:23/35/64/76/89/97/114` 覆盖三形式 + 拒绝（6 字段、`@daily`、缺 tz、坏 tz、epoch `at`、`every` 0/201、`maxRuns`+`at`、`catchUpOnce` 缺 `toleranceMs`、`toleranceMs` 无 `catchUpOnce`），拒绝对象带 `legal`。
  - 命令：`node --test test/facet-work-cadence.test.mjs` → 9/9 pass；含 DST 两例 `cron: DST — 09:00 keeps its wall time, the gap is skipped not shifted`。
- [x] 3.2 用存量 `paas` 作业的表达式、间隔规则、上限与补跑配置做兼容性对拍，逐条列出被拒表达式与转写建议；验证：对拍产出一份清单，条目数与存量作业数一致，无静默丢弃。
  - 证据：`scripts/facet-work-compat.mjs:41` `translateJob`、`:124` `compatReport`；真实存量 `/Users/chengsishi/finddata/paas/cron-store/jobs.json`（7,426,334 bytes，sha256 前 16 `2ef0973727217451`）；报告 `openspec/changes/facet-work-route/notes/compat-jobs-2026-12-10.json`。
  - 命令：`node scripts/facet-work-compat.mjs --jobs /Users/chengsishi/finddata/paas/cron-store/jobs.json --out openspec/changes/facet-work-route/notes/compat-jobs-2026-12-10.json --catchup` → `{"ok":true,"total":752,"schedule":450,"accepted":450,"excluded":302,"rejected":0,"acceptedForms":{"at":50,"every":349,"cron":51},"notes":{"tzDefaulted":51,"anchorFromCreatedAt":0,"catchupDeclared":450}}`，exit 0（`rejected>0` 才 exit 1）。
- [x] 3.3 验证 `tick(now)` 的纯推进与重放：同一 `now` + 同一 store 状态得到同一触发集合；同一触发窗口重复推进只产生一次触发；验证：单测与一次手工重放。
  - 证据：`src/work.js:1305` `tick` 只读传入 `now`（`:942` 非有限数即 `BAD_CLOCK`，不回退 `Date.now()`）；`test/facet-work-engine.test.mjs:74` “same now + same store state yields the same trigger set (replay), then no duplicate”。
  - 命令：`node --test --test-concurrency=1 test/facet-work-engine.test.mjs` → 19/19 pass（含 `tick refuses a non-finite clock instead of falling back to Date.now()`）。
- [x] 3.4 验证 import 无副作用：只 import 包不调用 `tick` 时无定时器/无触发；验证：self-check 断言 + 进程内计时器计数为 0。
  - 证据：`test/facet-work-import-purity.test.mjs:14` 在子进程 import 后断言 `timers=[]`、`timerDelta=[]`、`routes=6`、`seams=[5 条]`、`states=8`、`FACET_ROOT`/`~/.facet` 均未创建。
  - 命令：`node --test test/facet-work-import-purity.test.mjs` → 3/3 pass；self-check 的 `[ok] import started no timer`（`scripts/self-check.mjs` 第 11 行输出）。

## 4. 分派与执行器

- [x] 4.1 实现纯函数 `dispatch(requires, listingsSnapshot, allowed_harnesses)`：`unknown` 不计为 `present`，排序按核证分数降序、id 升序，无随机；验证：同一输入两次调用得到同一候选序列，第三方按同规则复算一致。
  - 证据：`src/work.js:548` `dispatch`：只收 `verified === "present"`，kind 限 `persona/cluster/a2a/tool`，排序 `score desc, id asc`，`allowed_harnesses` 硬过滤。
  - 命令：`node --test test/facet-work-dispatch-evidence.test.mjs` → 13/13 pass；含 `dispatch is a pure function: same input twice, same candidate sequence`、`unknown is not present: unverified listings never run`。
- [x] 4.2 定义执行器契约（`kind: tool | harness`、能力声明、`execute(task, lease)` 交回证据草稿）；验证：缺方法的执行器在注册时即报错，不等到执行中。
  - 证据：`src/work.js:690` `assertExecutor`（缺 `execute` 或未知 kind 即拒）、`:710` `createExecutorRegistry`（`listings()` 用 `candidateKind` 桥接 executor 词汇与 listing 词汇）、`:1330` `complete(id,{evidence})` 承接宿主延迟结算。
  - 命令：`test/facet-work-dispatch-evidence.test.mjs:101` → “executor registry refuses a broken executor at registration, not mid-run” pass。
- [x] 4.3 实现内置 `tool` 执行器（HTTP JSON-RPC 调已挂牌工具，零依赖 fetch）与 harness 执行器接线（复用 harness 路由 adapter）；验证：一台只有 tool 执行器的机器能跑通一条 tool 任务。
  - 证据：`src/work.js:744` `createToolExecutor`（`tools/call` + `AbortController`）、`:820` `createHarnessExecutor`（复用 harness registry）。
  - 命令（裸机链，`notes/bare-machine-2026-12-10.txt`）：`/tmp/facet-bare/app` 只装本地 tarball（`npm ls --all` 仅 `@finddatatechnology/facet-kernel@0.1.2`），loopback JSON-RPC 返回 `BARE-OK`；`tick --once` → `"triggers":[{"taskId":"bare-tool-task","state":"committed","verdict":"pass","executor":"local-tool","items":[{"id":"exit",...,"observed":0},{"id":"body",...,"observed":"BARE-OK"}]}]`；tool server 记到真实 `tools/call {"name":"echo","arguments":{"hello":"bare"}}`。
- [x] 4.4 实现「无合规候选/无执行器」路径：任务以 `not_executed` + 原因结算、不阻塞队头、不补跑旧窗口；验证：删掉执行器注册后触发一条到期任务，读面显示 `not_executed` 与 `no_executor`。
  - 证据：`src/work.js:1061` `executeDue` 先 `dispatch` 再 `:987` `settleNotExecuted`（把 `nextAt` 推到 `nextAfter(cadence, windowStart)`，旧窗口不补）；`:75` 原因闭集含 `no_executor`/`expired`。
  - 命令：`test/facet-work-engine.test.mjs:150` → “a due task with no executor settles not_executed(no_executor) and does not block the head” pass；`:170` → “an executor that appears later runs the next window, never the missed one” pass。

## 5. 证据、结算与账

- [x] 5.1 实现证据包求值（确定性 kind 复用 `task-contract`，`llm-judged` 需注入判定器，`unknown` 不得折算 `pass`）；验证：三态用例各一，第三方用同一证据包复算得到同一结论。
  - 证据：`src/work.js:677` `evaluateEvidence`：outcome 优先级 `fail > unknown > pass`；无 judge 的 `llm-judged` → `unknown`；未知 kind → `unknown`；`artifact-*` 只读 evidence bundle，不读执行者磁盘。
  - 命令：`test/facet-work-dispatch-evidence.test.mjs:112/132/143` → 三态、无 judge、artifact 隔离三条均 pass。
- [x] 5.2 实现 `ledger.append(row)` 窄接口与本地默认账（字段即 `unified-call-ledger`），宿主可注入且不产生第二本账；验证：一次任务执行只落一行，注入宿主账时本地默认账不再重复写。
  - 证据：`src/work.js:1014` `ledgerRows`（`run/principal/actor/tenant/audience/tool/outcome/rows/tokens/latency/ts/grant_jti/task/windowStart/executor/catchUp`）、`:1009` `appendLedgerRow`（有注入 sink 就只写宿主）。
  - 命令：`test/facet-work-engine.test.mjs:287` → “one execution writes exactly one ledger row; an injected ledger suppresses the local one” pass；裸机 readback → `ledgerRows:1`。

## 6. 驱动器与发布物

- [x] 6.1 增加 `bin/facet-kernel.mjs` 驱动 `tick(now)`（OS 定时器只存在于驱动器），`package.json` 暴露 `bin` 与 `./work` 导出；验证：`facet-kernel up` 在空用户根上启动、`SIGTERM` 干净退出。
  - 证据：`packages/facet-kernel/bin/facet-kernel.mjs:86`（`up`，`:117` SIGTERM handler）；`package.json:24`（`exports["./work"]`）、`:25`（`./work-store`）、`:43-45`（`bin.facet-kernel`）。
  - 命令：`node packages/facet-kernel/bin/facet-kernel.mjs up --root /tmp/facet-driver-root --interval-ms 400` 后 `kill -TERM` → `{"event":"up",...,"backend":"sqlite"}`、2 × `{"event":"tick",...,"triggers":0}`、`{"event":"stopped","signal":"SIGTERM"}`，driver exit 0，自动建 `work/work.sqlite{,-shm,-wal}`。
- [x] 6.2 更新 `README.md` 五路由表（work 行：宿主给执行器，内核给时钟与判定）与安装示例；验证：README 里的命令逐条可运行。
  - 证据：`packages/facet-kernel/README.md:3`（“five host-agnostic route seams”）、`:61`（新节 “Work route: tasks, cadence, one clock”）、`:99`（`facet-kernel up --interval-ms 30000 --root ~/.facet`）。
  - 命令：README 的 `tick --once` 与 `up` 两条按 6.1/4.3 原样跑通（tarball 安装见 4.3，registry 安装见 7.1 BLOCKED）。
- [x] 6.3 包体与依赖体检：确认零运行时依赖、`files` 含新文件、版本仍 `0.x`；验证：`npm pack --dry-run` 列表与设计一致。
  - 证据：`packages/facet-kernel/package.json:3`（version `0.1.2`，**故意不提版**：`scripts/check-substrate-kernel.mjs` 会拿 registry latest 比对，提版即 `VERSION DRIFT`）、`:27-35`（`files` 含 `src`、`bin`、`scripts/self-check.mjs`）、`dependencies: {}`。
  - 命令：`npm pack --dry-run` → 26 files / package 67.7 kB / unpacked 235.3 kB，含 `src/work.js`(58.6 kB)、`src/work-store.js`(21.0 kB)、`bin/facet-kernel.mjs`。

## 7. 无壹座验收链（集成）

- [ ] 7.1 在屏蔽壹座域名与进程的机器上，从公开包安装 → 声明一条节奏 → 到点触发一条 tool 任务 → 落一行账 → 暂停/恢复；验证：全链一次跑通并留下命令与输出作为证据。
  - 状态：**BLOCKED（未勾）**。解除条件：`@finddatatechnology/facet-kernel` 发布含 work 路由的新版本后，在干净机器按本项重跑并保留输出。
  - 已做（本地 tarball，非公开包）：`notes/bare-machine-2026-12-10.txt` —— `/tmp/facet-bare/app` 仅装 `finddatatechnology-facet-kernel-0.1.2.tgz`（67,843 B，`npm ls --all` 只有一包）；`declare` 一条 3s 后到期的 `at` 任务；loopback JSON-RPC 返回 `BARE-OK`；`tick --once` → `committed/pass`；readback → `ledgerRows:1`、`paused:true`、`resumedRunning:true`。
  - 未满足点：`npm view @finddatatechnology/facet-kernel version` → `0.1.2`（不含 work 路由）。提版+发布属 release lane，不在本 lane 权限；本 tree 也刻意不提版（见 6.3）。
- [ ] 7.2 同一机器再挂壹座消费内核，对同一排期跑一个触发窗口；验证：只产生一条触发记录，无双时钟。
  - 状态：**BLOCKED（未勾）**。解除条件：change `adopt-facet-work-route` 完成单 cell 灰度接入、宿主 driver 与内核同 space 后，用两个 tick 源对同一排期跑一个窗口。
  - 已做（内核级）：`test/facet-work-engine.test.mjs:102` → “a second tick source in the same space is refused as busy with the holder” pass（第二个 engine 拿 `{busy:true, holder}`）。宿主接入未开始（`lib/substrate-kernel.js:66` 的 work seam 目前只做健康探针，不驱动 tick）。

## 8. 消费方收敛（跨仓）

- [ ] 8.1 抓取线 CronJob 保留为触发源，触发后创建/推进 work 路由任务；验证：一次 CronJob 触发只对应一个任务地址，任务状态可在内核读面查到。
  - 状态：**BLOCKED（未勾）**。解除条件：`industry-crawl-gitops` 仓在本机可用后，把 CronJob 处理器改为 `work.declare`/`runNow` 并做一次触发对账。
  - 检查命令：`ls -d /Users/chengsishi/finddata/industry-crawl-gitops` → `No such file or directory`（2026-12-10 复核仍不存在）。

## 9. 归属台账与文档

- [ ] 9.1 把 `fd-infra-deploy/tools/execution-module-attribution.json` 中 `lib/rhythm.js` 从 `undecided` 归为 `kernel` 并给理由；验证：`tools/check_execution_module_attribution.py` 通过。
  - 状态：**BLOCKED（未勾）**。解除条件：(a) `fd-infra-deploy` 未解决的 merge 冲突（2026-12-10 复核仍有 4 个 `UU`，分支 `lane-hi-reader-probes`）由其 owner 处理并接收本次 patch；(b) 该仓还缺 `lib/subagent-metering.js`、`lib/zero-output-warn.js` 两条登记（本 tree 里两者都是纯模块），否则 checker 不可能整体绿。
  - 已做（scratch，未写别人的树）：`/tmp/attr-check/` 拷贝 checker + attribution，把 `lib/rhythm.js` 改为 `tier:"kernel"`、写明理由、`consumers:["agent-runner/scheduler.js","agent-runner/rollover.js","lib/pack-manifest.js"]`（真实 importer，已 grep 核对，不是旧记录的 `cron.js`）；`PAAS_REPO=<worktree> python3 check_execution_module_attribution.py --ref HEAD` → 仅剩两条 `MISSING_IN_ATTRIBUTION`，exit 1；未打补丁的基线输出完全相同。patch 原文见 `notes/attribution-rhythm-2026-12-10.md`。
- [x] 9.2 在 `kernel-host-consumption` 的归属数据声明里登记 work 路由（权威文件 + 宿主消费点或「尚未接入」）；验证：体检能读出五条路由且与包导出一致。
  - 证据：`packages/facet-kernel/source-of-truth.json:38-45`（`work` 条目：`impl: packages/facet-kernel/src/work.js`、`consumers:["scripts/facet-work-compat.mjs"]`、`form:"local-source"`、note 明写宿主未接入）；`lib/substrate-kernel.js:66`（第五条 seam `work`：files 为 `work.js`+`work-store.js`，check 验 `createWorkEngine`/`parseCadence`/`WORK_STATES.length===8`/含 `not_executed`）；`scripts/check-kernel-consumption.mjs:84-103`（台账路由集 vs 包导出 `KERNEL_ROUTE_SEAMS` 一致性检查）。
  - 命令：`node scripts/check-substrate-kernel-routes.mjs` → exit 0，五条均 `{ok:true,files:true,callable:true}`，`missing: []`；`node scripts/check-kernel-consumption.mjs` → `✓ work: local-source …`、`✓ route set matches the package exports (5: harness, capability, memory, economic, work)`；整体 exit 1 只因既有 `✗ economic: own-implementation`（与本次无关）。
- [ ] 9.3 `paas/CONTEXT.md` 的任务/工作节奏词条指回 work 路由（宿主只保留执行槽/驻留等运行时词）；验证：词条里不再把任务语义定义在平台侧。
  - 状态：**BLOCKED（未勾）**。`CONTEXT.md` 不在本 lane 的写入 allowlist，且本 tree 里该文件**未被本次改动**（`git status --porcelain CONTEXT.md` 为空）。
  - 现状（`CONTEXT.md:169-171`）：`**工作节奏（Work Rhythm）**: Agent 服务声明的日程与事件源清单，平台据此注入自主回合……` —— 任务语义仍挂在平台侧，与本 spec 冲突。
  - 解除条件：把 `CONTEXT.md` 加入允许写入面（或由 change `adopt-facet-work-route` 一并改），把词条改为「work 路由的任务信封 + 节奏声明，平台只是执行槽实现与读面映射」。

## 10. 集成检查

- [x] 10.1 `openspec validate facet-work-route --strict` 通过。
  - 命令：`cd /Users/chengsishi/finddata/openspec && openspec validate facet-work-route --strict` → `Change 'facet-work-route' is valid`，exit 0。
  - 命令（本 tree）：`cd <worktree> && openspec validate facet-work-route --strict` → 同样 valid、exit 0，另有 4 条 `ℹ [INFO] … target spec does not exist`：本 worktree 只签出 447/842 份 spec，`substrate-kernel` 等基线 spec 不在本 tree，MODIFIED delta 无法在此比对；canonical store 里 5 份基线都在，无 INFO。
- [x] 10.2 跑受影响单测（内核包 + 导入器状态映射）并记录结果；全量仍交 CI。
  - 命令：`node --test --test-concurrency=1 test/facet-work-store.test.mjs test/facet-work-cadence.test.mjs test/facet-work-engine.test.mjs test/facet-work-dispatch-evidence.test.mjs test/facet-work-import-purity.test.mjs test/facet-work-compat.test.mjs` → **64 tests / 63 pass / 1 skip / 0 fail**（store 15、cadence 9、engine 19、dispatch-evidence 13、import-purity 3、compat 5）。
  - 命令：`node --test test/check-kernel-consumption.test.mjs` → 7/7 pass；`node packages/facet-kernel/scripts/self-check.mjs` → 32 × `[ok]`、`self_check_ok:true`；`biome check`（19 个改动路径）→ 无 error/warning。
  - 导入器状态映射属 B（`adopt-facet-work-route`），随 B 补；本项内核侧部分完成。

## Workflow follow-up

- 壹座宿主迁移（`jobs.json` 导入、状态映射、单 cell 切换与回滚）、`fleet-reconcile` 的 cadence 收敛与 `task-flow` 的「实现而非权威」声明，由 `paas` 仓 change `adopt-facet-work-route` 承接；7.2「挂上壹座无双触发」依赖其完成。
- **类型面欠账**：`packages/facet-kernel/src/index.d.ts` 的 `SUBSTRATE_ROUTES` 类型仍是旧 key（无 `work`），也不含 `KERNEL_ROUTE_SEAMS`。该文件不在本 lane 写入 allowlist，且本仓 CI 不对该包跑 typecheck，故留作 follow-up（下次动这个包时一并补）。
- **ledger spec 待跟进**：`NOT_EXECUTED_REASONS` 新增的 `no_executor` / `expired` 两个原因尚未写进 `openspec/specs/agent-run-ledger`（或 task-contract 的 reason 闭集），archive 前需补一条 spec delta 或确认属实现细节。
- 归档后核对 `openspec/specs/substrate-kernel/spec.md` 与 `substrate-kernel-package/spec.md` 的 Purpose 段是否仍写「四条路由」；若 archive 不更新 Purpose，按项目规则用一次 purpose-only 维护变更修正，不直接手改 spec。
- 本 tree 的 `openspec/changes/facet-work-route/` 是未跟踪副本；`/Users/chengsishi/finddata/openspec/changes/facet-work-route/` 另有一份 2026-12-08 的同名副本（tasks.md 仍是旧 worktree 的记录）。archive 前确认以哪份为准，避免拿旧证据归档。
