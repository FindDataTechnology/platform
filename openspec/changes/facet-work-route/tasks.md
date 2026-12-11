# Tasks

> 证据约定：`path:line` 均指**本** worktree `/Users/chengsishi/finddata/paas-tide-facetwork2-wt`
> （分支 `tide/facetwork2`，基线 `5f422443e75f19c5aeec810453e8427635d05db8`），日期 **2026-12-11**。
> 运行时：本机默认 `node` 为 **v26.13.0**（自带 `node:sqlite`，`test/facet-work-store.test.mjs` 的 sqlite 用例真跑，无 skip）。
> 纪律：不构建、不提交、不合并；全量交 CI，本机只跑受影响的单文件测试。
>
> **证据换基说明**：本文件 2026-12-10 那版指向另一个 worktree `paas-tide-consume2-wt`（分支 `tide/consume2`），
> 该树不在本机。本树经 `integrate/facet-work` 合并进来的是 work 路由的**较早修订**，与那份证据对不上
> （`work.js` 1210 行 vs 1430 行；缺 `CARD_FIELDS` / `WORK_LEDGER_FIELDS` / `attributeUsage` / `chooseBackend`）。
> 因此本版把每条证据重跑在本树上，并补上本树缺失的四项（见 §1.1 的「本 lane 补丁」与 §2.2、§5.2）。
> `notes/` 下 2026-12-08 / 2026-12-10 两批属于旧 worktree，仍只作历史参考，引用一律用本文件内的新命令输出。

## 1. 内核 work 路由骨架

- [x] 1.1 在 `packages/facet-kernel/src/work.js` 建立路由导出面（任务 CRUD、`tick(now)`、执行器注册、证据求值入口），并在 `src/index.js` 暴露 `work` 与 `SUBSTRATE_ROUTES.work`；验证：`node scripts/self-check.mjs` 报告五路由齐全。
  - 证据：`packages/facet-kernel/src/work.js:904`（`createWorkEngine`；方法 `declare:1123` / `tick:1280` / `runNow:1242` / `complete:1257` / `pause:1211` / `resume:1219` / `cancel:1232` / `delete:1238` / `summary:1326`）、`src/index.js:21`（`export * as work`）、`:41`（`SUBSTRATE_ROUTES.work`）、`:51`（`KERNEL_ROUTE_SEAMS` 五 seam）、`:241`（`createKernel().work`）。
  - **本 lane 补丁（信封往返）**：`validateRunCard` 原先用白名单重建卡片，把 `flow` / `site` / `sourceTag` / `upstream` / `guard` / `principal` / `actor` / `tenant` / `audience` **静默丢弃**；一张宿主导出的 Run Card 交回来就丢了流程归属与站点，违反 `task-contract` delta「与既有卡片往返」（流程、站点、判据、裁定与执行历史保持不变）。现改为声明 `CARD_FIELDS`（`work.js:75`）、`CARD_FORBIDDEN_FIELDS`（`:122`）并按 `CARD_FIELDS` 逐字段搬运（`:870` `const carried = {}`），仍拒绝宿主句柄；`src/index.js:22` 一并导出。
  - 命令：`node packages/facet-kernel/scripts/self-check.mjs` → exit 0，**40 × `[ok]`、0 × `[fail]`**，末行 `"self_check_ok": true`。
  - 命令（红绿）：`node /tmp/redcheck2/probe.mjs <HEAD 版 work.js>` → `{"flow":null,"site":null,"principal":null,"tenant":null,"hasWorkLedgerFields":null,"hasAttributeUsage":"undefined"}`；同一探针打本树 → `{"flow":"ops/nightly","site":"shenzhen-1","principal":"user:c","tenant":"finddata","hasWorkLedgerFields":15,"hasAttributeUsage":"function"}`。
- [x] 1.2 把 `src/harness.js` 头注里「the host owns scheduling」改为「宿主提供执行器，调度在 work 路由」；验证：`grep -n "host owns" src/harness.js` 无匹配，self-check 通过。
  - 证据：`packages/facet-kernel/src/harness.js:4-7` —— “The host supplies executors (harness adapters or tool executors) and composition/metering; SCHEDULING lives in the work route (`src/work.js`) — `tick(now)` is injected, the host does not own a second clock.”
  - 命令：`grep -n "the host owns scheduling\|host owns" packages/facet-kernel/src/harness.js` → 无输出，exit 1。

## 2. Store 与租约

- [x] 2.1 定义 `src/work-store.js` 窄接口（任务、任务租约、tick 租约、证据、结算引用）并实现 `node:sqlite` 后端；验证：契约测试覆盖创建/读取/状态推进/崩溃后重开。
  - 证据：`src/work-store.js:29`（`WORK_STORE_BACKENDS` 声明各后端能力）、`:77`（`openSqlite`：`DatabaseSync` + `journal_mode=WAL` + `BEGIN IMMEDIATE` + `busy_timeout`）、`:177`（sqlite `acquireLease`，generation 单调）、`:478`（`createWorkStore`）。
  - 命令：`node --test --test-concurrency=1 test/facet-work-store.test.mjs` → **11 tests / 11 pass / 0 fail / 0 skip**；含 `sqlite: task CRUD survives a reopen` 与跨进程 `sqlite: two processes racing one lease produce exactly one winner`。
- [x] 2.2 实现 JSONL 回退后端并跑同一套契约测试；验证：同一测试文件对两个后端各跑一遍通过。
  - 证据：`src/work-store.js:232`（`openJsonl`：append-only 事件 + 打开时 replay + 尾行撕裂容忍 + 中间坏行报 `STORE_CORRUPT`）；`test/facet-work-store.test.mjs:28` 用 `for (const backend of ["sqlite","jsonl"])` 对两个后端跑同一组契约。
  - **本 lane 补丁（账本不分裂）**：`auto` 原先只看运行时能力（`sqliteAvailable() ? "sqlite" : "jsonl"`），同一个用户根在“有 sqlite 的进程”和“没有 sqlite 的进程”下会各写一本书（`work.sqlite` 与 `work.events.jsonl`），彼此看到 0 个任务——换 harness 排期就消失，违反 `substrate-kernel`「任务与排期状态归用户根并跨 harness 存活」。现改为 `chooseBackend`（`work-store.js:449`）**先看根里已有的书**，再看运行时；根里有 sqlite 书而本运行时读不了时以 `BACKEND_UNAVAILABLE` 结构化拒绝，不再起第二本空书；`openJsonl` 打开即建空书文件作为“这本根是 jsonl”的落盘标记（`:238`）。`WORK_BOOK_FILES`（`:433`）把文件名收敛成一份常量。
  - 命令：同上 → `jsonl: a torn tail line is dropped, earlier records survive`、`a corrupt middle line is named, not papered over`、`auto follows the book already in the root, not the runtime`、`auto refuses to start a second book when the root holds sqlite this runtime cannot read`、`opening a jsonl book creates the on-disk marker even before the first write` 均 pass。
  - 红绿：把 HEAD 版 `work-store.js` + 旧语义 shim 放镜像目录跑同一测试文件 → **8 pass / 3 fail**，首条失败为 `AssertionError [ERR_ASSERTION]: auto must follow the jsonl book already in this root`；本树同文件 **11/11 pass**。
- [x] 2.3 实现任务租约与 tick 租约的 CAS 语义（互斥单位=工作台、续约单调、超时可接管、过期可见）；验证：并发两个进程抢同一租约，只有一个成功，另一个收到结构化 `busy`。
  - 证据：三后端各自的 `acquireLease`（sqlite `:177` / jsonl `:320` / memory `:390`，冲突返回 `{ok:false,code:"BUSY",lease:{holder,expiresAt}}`）；引擎以 `card.workbench ?? id` 作互斥单位。
  - 命令：`test/facet-work-store.test.mjs` → “sqlite: two processes racing one lease produce exactly one winner” pass（两进程恰好一个 `ok:true`，另一个 `BUSY`）；`test/facet-work-engine.test.mjs` → “working on the same workbench is refused as busy, not run twice” pass。
- [x] 2.4 用 `agent-run-ledger` 八态替换初版状态词，并写死闭集校验；验证：写入闭集外状态被结构化拒绝，错误里给出合法集合。
  - 证据：`src/work.js:33`（`WORK_STATES` 八态）、`:140`（`TRANSITIONS`）、`:44`（`NOT_EXECUTED_REASONS` 五原因：`guard_false` / `guard_unsettled` / `upstream_not_executed` / `no_executor` / `expired`）。
  - 命令：`test/facet-work-engine.test.mjs` → “closed state set: transition rejects an unknown state and an illegal move” pass（断言 `err.details.legal.length === WORK_STATES.length` 且 `from === "pending"`）。
  - 注：`predecessor` 词汇映射（`queued/running/done/failed/interrupted` → 闭集）在本树是宿主读面的数据声明 `server/facet-work-cell.js:29`（`EXECUTION_TO_TASK_STATE`）与 `:39`（`TASK_STATE_TO_READ_LABEL`），本 lane 的写入面不含该文件，未改动。它们已是代码常量而非注释。

## 3. 节奏与时钟

- [x] 3.1 实现节奏声明三种形式（cron 5 字段 + 显式 IANA `tz`、一次性绝对时刻、`every` 间隔 1–200 × 分钟/小时/天/周）与可选 `maxRuns`、错窗策略；6 字段/秒级/宏一律 fail closed；验证：单测覆盖合法与拒绝两类，拒绝信息给出合法形状。
  - 证据：`src/work.js:361` `parseCadence`；`test/facet-work-cadence.test.mjs` 覆盖三形式与拒绝（6 字段、`@daily`、缺 tz、坏 tz、epoch `at`、`every` 0/201、`maxRuns`+`at`、`catchUpOnce` 缺 `toleranceMs`、`toleranceMs` 无 `catchUpOnce`），拒绝对象带 `legal`。
  - 命令：`node --test test/facet-work-cadence.test.mjs` → **9 / 9 pass**；含 DST 两例（`:82` “09:00 local keeps its wall time across DST”、`:94` “a DST-gap wall time is skipped, not shifted silently”）。
- [x] 3.2 用存量 `paas` 作业的表达式、间隔规则、上限与补跑配置做兼容性对拍，逐条列出被拒表达式与转写建议；验证：对拍产出一份清单，条目数与存量作业数一致，无静默丢弃。
  - 证据：`scripts/facet-work-compat.mjs:38` `translateJob`、`... compatReport`；真实存量 `/Users/chengsishi/finddata/paas/cron-store/jobs.json`（7,426,334 bytes，sha256 前 16 `2ef0973727217451`）。
  - 命令：`node scripts/facet-work-compat.mjs --jobs /Users/chengsishi/finddata/paas/cron-store/jobs.json --out /tmp/fwref/compat.json --catchup` → `total:752, schedule:450, accepted:450, excluded:302, rejected:0`；`items` 长度 **752 = 输入记录数**，状态分布 `{excluded:302, accepted:450}`，无第三种静默结果，exit 0。
  - 注：`notes.compat-jobs-2026-12-10.json` 里 `catchupDeclared:450` 是本树的旧计数口径；本树重跑为 **51**，与 `acceptedForms.cron:51` 一致（补跑声明只加给 cron 作业，见 `scripts/facet-work-compat.mjs:85`），属修正而非回归。
- [x] 3.3 验证 `tick(now)` 的纯推进与重放：同一 `now` + 同一 store 状态得到同一触发集合；同一触发窗口重复推进只产生一次触发；验证：单测与一次手工重放。
  - 证据：`src/work.js:1280` `tick` 只读传入 `now`（`toMs` 非有限数即 `INVALID_TIME`，不回退 `Date.now()`）。
  - 命令：`node --test --test-concurrency=1 test/facet-work-engine.test.mjs` → **17 / 17 pass**，含 “tick: same now + same store state yields the same trigger set (replay), then no duplicate”（复制 JSONL 书后重放，第二个 tick 触发数 0）。
- [x] 3.4 验证 import 无副作用：只 import 包不调用 `tick` 时无定时器/无触发；验证：self-check 断言 + 进程内计时器计数为 0。
  - 证据：`test/facet-work-import-purity.test.mjs:15` 在**子进程**里 import `src/index.js`，断言 `timers=[]`（`getActiveResourcesInfo` 差集无 `Timeout`/`Immediate`）、`routes=6`、`summary.routes.work===true`，且 `$HOME/.facet` 未被创建。
  - 命令：`node --test test/facet-work-import-purity.test.mjs` → **1 / 1 pass**；self-check 含 `[ok] import started no timer`，`self_check_ok: true`。

## 4. 分派与执行器

- [x] 4.1 实现纯函数 `dispatch(requires, listingsSnapshot, allowed_harnesses)`：`unknown` 不计为 `present`，排序按核证分数降序、id 升序，无随机；验证：同一输入两次调用得到同一候选序列，第三方按同规则复算一致。
  - 证据：`src/work.js:531` `dispatch`：只收 `verified === "present"`，kind 限 `persona/cluster/a2a/tool`，排序 `score desc, id asc`，`allowed_harnesses` 硬过滤。
  - 命令：`node --test test/facet-work-dispatch-evidence.test.mjs` → **7 / 7 pass**，含 “dispatch: deterministic order (score desc, id asc), unknown excluded”、“dispatch: allowed_harnesses is a hard filter; no candidate means empty”、“dispatch: accepts an id→listing map and never invents a fifth type”。
- [x] 4.2 定义执行器契约（`kind: tool | harness`、能力声明、`execute(task, lease)` 交回证据草稿）；验证：缺方法的执行器在注册时即报错，不等到执行中。
  - 证据：`src/work.js:658` `createExecutorRegistry`（注册即 `assertExecutor`，缺 `execute` 或未知 kind 立拒）、`:1257` `complete(id,{evidence})` 承接宿主延迟结算（`deferred` 执行器）。
  - 命令：`test/facet-work-dispatch-evidence.test.mjs` → “executor contract: a missing execute fails at registration, not mid-run” pass。
- [x] 4.3 实现内置 `tool` 执行器（HTTP JSON-RPC 调已挂牌工具，零依赖 fetch）与 harness 执行器接线（复用 harness 路由 adapter）；验证：一台只有 tool 执行器的机器能跑通一条 tool 任务。
  - 证据：`src/work.js:693` `createToolExecutor`（`tools/call` + `AbortController`）、`:742` `createHarnessExecutor`（复用 harness registry）。
  - 命令：`test/facet-work-engine.test.mjs` → “tool executor runs on a machine with no harness (commit via evidence)” pass（断言 `method:"tools/call"`、`params.name`、终态 `committed`）。
- [x] 4.4 实现「无合规候选/无执行器」路径：任务以 `not_executed` + 原因结算、不阻塞队头、不补跑旧窗口；验证：删掉执行器注册后触发一条到期任务，读面显示 `not_executed` 与 `no_executor`。
  - 证据：`src/work.js` `executeDue` 先 `registry.match` 再 `settleNotExecuted`（把 `nextAt` 推到下一未来窗口，旧窗口不补）；原因闭集含 `no_executor` / `expired`（`:44`）。
  - 命令：`test/facet-work-engine.test.mjs` → “no executor: not_executed + no_executor, and the next task still runs” pass（同一 tick 里 tool 任务 `not_executed/no_executor`、harness 任务 `committed`，且 `not_executed` 不可复活）；“pause holds triggers; resume continues from the next future window (no replay)” pass。

## 5. 证据、结算与账

- [x] 5.1 实现证据包求值（确定性 kind 复用 `task-contract`，`llm-judged` 需注入判定器，`unknown` 不得折算 `pass`）；验证：三态用例各一，第三方用同一证据包复算得到同一结论。
  - 证据：`src/work.js:601` `evaluateEvidence`：outcome 优先级 `fail > unknown > pass`；无 judge 的 `llm-judged` → `unknown`；未知 kind → `unknown`；`artifact-*` 只读 evidence bundle，不读执行者磁盘。
  - 命令：`test/facet-work-dispatch-evidence.test.mjs` → “evidence: pass / fail / unknown are distinct and third-party replayable”、“evidence: llm-judged needs an injected judge; a throwing judge is unknown”、“evidence: an unsupported kind is unknown (fail closed), never pass” 均 pass。
- [x] 5.2 实现 `ledger.append(row)` 窄接口与本地默认账（字段即 `unified-call-ledger`），宿主可注入且不产生第二本账；验证：一次任务执行只落一行，注入宿主账时本地默认账不再重复写。
  - 证据：`src/work.js:770` `createLocalLedger`（`append` → store 的 `ledger` 记录）；`ledgerSink` 有注入即只写宿主。
  - **本 lane 补丁（统一账本字段）**：原先的账行只有 `id/taskId/kind/executor/provider/model/tokensIn/tokensOut/costUsd/startedAt/endedAt/windowStart/windowEnd/source`，缺 `unified-call-ledger` 要求的 `run/principal/actor/tenant/audience/tool/outcome/rows/tokens/latency/ts/grant_jti`，无法按租户或主体聚合，也没法按窗口回溯——「成本只记统一账本」只到“一本”没到“可读”。现账行按规范字段成形（`work.js:980`），归属取自卡片的委派字段、缺省回落到调度空间。
  - **本 lane 补丁（窗口重叠不重复计）**：新增纯函数 `attributeUsage(rows, windows)`（`work.js:814`）——一行落在**恰好一个**窗口才归该任务；落在两个及以上则**两个任务都不含**，以 `reason:"window_overlap"` 连两个 taskId 一并报出；不在任何窗口的报 `reason:"no_window"`。这是 spec 明文场景「窗口重叠不重复计」的落点，原先整条缺失。
  - 证据（新增导出）：`WORK_LEDGER_FIELDS`（`work.js:789`，15 字段）、`attributeUsage`（`:814`）；`src/index.js:22` 一并导出。
  - 命令：`test/facet-work-engine.test.mjs` → “one ledger row per execution; an injected host ledger replaces the local one” pass；“the ledger row carries the unified-call-ledger fields, the task and its window” pass（逐字段断言 15 个规范字段存在，`run=attributed:1`、`tenant`/`principal` 来自卡片、`tokens={in:1,out:1}`）；“attributeUsage: a row inside two windows belongs to neither (window_overlap), never double-counted” pass（`byTask.b` 为空、`excluded` 带 `window_overlap`+`["a","b"]`、同输入重算结果相等）。

## 6. 驱动器与发布物

- [x] 6.1 增加 `bin/facet-kernel.mjs` 驱动 `tick(now)`（OS 定时器只存在于驱动器），`package.json` 暴露 `bin` 与 `./work` 导出；验证：`facet-kernel up` 在空用户根上启动、`SIGTERM` 干净退出。
  - 证据：`packages/facet-kernel/bin/facet-kernel.mjs:72`/`:101`（`createWorkStore({dir: root/work})`）、`:163`（`process.once("SIGTERM", …)` → `{"event":"stopped","signal":"SIGTERM"}`）；`package.json:24`（`exports["./work"]`）、`:44`（`bin.facet-kernel`）。
  - 命令：`node packages/facet-kernel/bin/facet-kernel.mjs tick --once --root /tmp/facet-driver-root` → `{"driver":"facet-kernel","backend":"sqlite","space":"default","ok":true,"triggers":0,…,"summary":{…,"tasks":0,…}}`，exit 0，自动建 `work/work.sqlite`。
  - 命令：`node … up --root /tmp/facet-driver-root --interval-ms 300` 后 `kill -TERM <pid>` → `{"event":"up","backend":"sqlite","space":"default","intervalMs":300}` → 3 × `{"event":"tick",…,"triggers":0}` → `{"event":"stopped","signal":"SIGTERM"}`，进程干净退出；`ls /tmp/facet-driver-root/work/` → `work.sqlite`（唯一一本）。
- [x] 6.2 更新 `README.md` 五路由表（work 行：宿主给执行器，内核给时钟与判定）与安装示例；验证：README 里的命令逐条可运行。
  - 证据：`packages/facet-kernel/README.md:3`（“five host-agnostic route seams”）、`:69`（“Work route: tasks, cadence, one clock”）、`:53`/`:107`（`facet-kernel up --root ~/.facet --space default` / `up --interval-ms 30000`）。
  - 命令：`tick --once`（6.1）按 README 原样跑通；`up` 的 SIGTERM 停机见 6.1。
- [x] 6.3 包体与依赖体检：确认零运行时依赖、`files` 含新文件、版本仍 `0.x`；验证：`npm pack --dry-run` 列表与设计一致。
  - 证据：`packages/facet-kernel/package.json:3`（version `0.1.2`，**故意不提版**：`scripts/check-substrate-kernel.mjs` 会拿 registry latest 比对，提版即 `VERSION DRIFT`）；`package.json` **无 `dependencies` 键**（零运行时依赖）；本 lane 未加新文件，`files` 无需变更。
  - 命令：`cd packages/facet-kernel && npm pack --dry-run` → **26 files / package 79.8 kB / unpacked 279.6 kB**，含 `src/work.js`(57.7 kB)、`src/work-store.js`(22.1 kB)、`bin/facet-kernel.mjs`(9.7 kB)。

## 7. 无壹座验收链（集成）

- [ ] 7.1 在屏蔽壹座域名与进程的机器上，从公开包安装 → 声明一条节奏 → 到点触发一条 tool 任务 → 落一行账 → 暂停/恢复；验证：全链一次跑通并留下命令与输出作为证据。
  - 状态：**BLOCKED（未勾）**。解除条件：`@finddatatechnology/facet-kernel` 发布含 work 路由的新版本后，在干净机器按本项重跑并保留输出。
  - 2026-12-11 复核：本树 `package.json:3` 仍是 `0.1.2`，且 6.3 明说不提版；发布属 release lane，不在本 lane 权限。本 lane 未做裸机 tarball 复跑（旧记录见 `notes/bare-machine-2026-12-10.txt`，属另一 worktree）。
- [ ] 7.2 同一机器再挂壹座消费内核，对同一排期跑一个触发窗口；验证：只产生一条触发记录，无双时钟。
  - 状态：**BLOCKED（未勾）**。解除条件：一次真实的壹座部署与内核驱动**同 space** 对同一排期跑一个窗口（本仓单测不是部署）。
  - 2026-12-11 已做的内核级证据：`test/facet-work-engine.test.mjs` → “tick: a second tick source for the same space is refused with the holder” pass（第二个 ticker 拿到 `{ok:false, code:"BUSY", holder:"OTHER"}`）。
  - 本树已有宿主接入（`server/facet-work-cell.js:189` `space = "cell"`），cell 的 tick 归内核引擎；`space` 不同即任务集不同，不会互抢——但“挂上壹座同一排期一个窗口”仍需真部署，故不勾。

## 8. 消费方收敛（跨仓）

- [ ] 8.1 抓取线 CronJob 保留为触发源，触发后创建/推进 work 路由任务；验证：一次 CronJob 触发只对应一个任务地址，任务状态可在内核读面查到。
  - 状态：**BLOCKED（未勾）**。解除条件：`industry-crawl-gitops` 仓在本机可用后，把 CronJob 处理器改为 `work.declare`/`runNow` 并做一次触发对账。
  - 2026-12-11 复核：`ls -d /Users/chengsishi/finddata/industry-crawl-gitops` → `No such file or directory`。

## 9. 归属台账与文档

- [ ] 9.1 把 `fd-infra-deploy/tools/execution-module-attribution.json` 中 `lib/rhythm.js` 从 `undecided` 归为 `kernel` 并给理由；验证：`tools/check_execution_module_attribution.py` 通过。
  - 状态：**BLOCKED（未勾）**。解除条件：`fd-infra-deploy` 的合并冲突由其 owner 处理完并接收本次 patch；且该仓还需补 `lib/subagent-metering.js`、`lib/zero-output-warn.js` 两条登记，否则 checker 不可能整体绿。
  - 2026-12-11 复核：`cd /Users/chengsishi/finddata/fd-infra-deploy && git status --porcelain | grep -c "^UU"` → **4**（冲突仍在，`tools/execution-module-attribution.json` 存在但树不干净）。不往别人未解决的冲突树里写。
- [x] 9.2 在 `kernel-host-consumption` 的归属数据声明里登记 work 路由（权威文件 + 宿主消费点或「尚未接入」）；验证：体检能读出五条路由且与包导出一致。
  - 证据：`packages/facet-kernel/source-of-truth.json:41`（`work` 条目：impl `packages/facet-kernel/src/work.js`，`form:"local-source"`）；`lib/substrate-kernel.js:71-74`（第五条 seam `work`：files 为 `work.js`+`work-store.js`，check 验 `createWorkEngine`）；`scripts/check-kernel-consumption.mjs` 做台账路由集 vs 包导出 `KERNEL_ROUTE_SEAMS` 一致性检查。
  - 命令：`node scripts/check-substrate-kernel-routes.mjs` → `missing: []`，五条 `harness/capability/memory/economic/work` 均 `ok=true`。
  - 命令：`node scripts/check-kernel-consumption.mjs` → **exit 0**，五条全绿（`✓ harness` / `✓ capability` / `✓ memory` / `✓ economic` / `✓ work: local-source (consumed via scripts/facet-work-compat.mjs)`）。
  - 注：旧记录说该命令 exit 1、只因 `✗ economic: own-implementation`——那是旧 worktree 的状态；本树的 economic 已由 `lib/kernel-economic-provider.js` 消费，故整体绿。
- [x] 9.3 `paas/CONTEXT.md` 的任务/工作节奏词条指回 work 路由（宿主只保留执行槽/驻留等运行时词）；验证：词条里不再把任务语义定义在平台侧。
  - 证据（本树已满足，无需改动）：`CONTEXT.md:169-171` —— 「业务节奏（Work Rhythm）：work 路由（`@finddatatechnology/facet-kernel`）的节奏声明…**权威与触发判定在 work 路由，平台只提供执行器与读面**」；`CONTEXT.md:182` —— 「work 路由的任务信封（Run Card）与全程：闭集状态…**平台的任务引擎只是执行槽实现与读面映射，不定义任务语义**」。
  - 命令：`grep -n "自主回合\|工作节奏\|任务语义" CONTEXT.md` → 命中 `122/162/165/166/169/182`；其中 `165-166` 是「自主回合」词条（运行时概念，应留宿主），`169/182` 已指回 work 路由；无“平台据此注入/平台定义任务语义”的表述。
  - 注：本 lane 的写入面不含 `CONTEXT.md`，本项以“核验已满足”勾选，未改该文件（`git status --porcelain CONTEXT.md` 为空）。

## 10. 集成检查

- [x] 10.1 `openspec validate facet-work-route --strict` 通过。
  - 命令：`cd /Users/chengsishi/finddata/paas-tide-facetwork2-wt && openspec validate facet-work-route --strict` → `Change 'facet-work-route' is valid`，exit 0。
  - 附 4 条 `ℹ [INFO] … target spec does not exist`（`kernel-host-consumption` / `substrate-kernel` / `substrate-kernel-package` / `task-contract`）：本 worktree 只签出 452 份 spec，这四份基线不在本树，MODIFIED/RENAMED delta 无法在此比对；canonical store `/Users/chengsishi/finddata/openspec/specs/` 里四份都在，且那里同名 change 的 strict 校验同样通过。
- [x] 10.2 跑受影响单测（内核包 + 导入器状态映射）并记录结果；全量仍交 CI。
  - 命令：`node --test --test-concurrency=1 test/facet-work-store.test.mjs test/facet-work-cadence.test.mjs test/facet-work-engine.test.mjs test/facet-work-dispatch-evidence.test.mjs test/facet-work-import-purity.test.mjs test/facet-work-compat.test.mjs` → **50 tests / 50 pass / 0 fail / 0 skip**（store 11、cadence 9、engine 17、dispatch-evidence 7、import-purity 1、compat 5）。
  - 命令：`node --test --test-concurrency=1 test/check-kernel-consumption.test.mjs test/facet-kernel-acp-contract.test.mjs` → **9 / 9 pass**。
  - 命令：`node packages/facet-kernel/scripts/self-check.mjs` → exit 0，40 × `[ok]`，`self_check_ok:true`。
  - 未跑项（如实记录）：`biome check` —— 本树 `node_modules` 未安装（`ls node_modules | wc -l` → 0），无 `biome` 二进制；`test/facet-work-cell-integration.test.mjs` 与 `test/facet-kernel-memory.test.mjs` 因缺依赖在模块解析阶段即失败（`node-schedule`、`@finddatatechnology/yongyi-client`），与本变更无关。lint 交 CI。
  - 导入器状态映射属 B（`adopt-facet-work-route`，即 `server/facet-work-cell.js`），本 lane 无该文件写入权，随 B 补。

## Workflow follow-up

- **本 lane 未提交**：按派单纪律不 `git commit`，改动留在 `tide/facetwork2` 工作树（5 个文件），由 Tide gate 结算。
- **已分裂的旧根不会被自动合并**：`chooseBackend` 只保证“今后不再分裂”。一个根里若**已经**同时存在 `work.sqlite` 与 `work.events.jsonl`（旧代码在两种 Node 下各写过一本），仍按 sqlite 优先打开，另一本里的任务不会被并进来，也不会报错。上线前需要对这类根做一次人工核对（比对两本书的 task 数），或加一条 `BACKEND_AMBIGUOUS` 拒绝；本 lane 未做，避免在无迁移脚本时把宿主直接拦死。
- 壹座宿主迁移的剩余部分（`jobs.json` 导入的时效面、单 cell 灰度与回滚）、`fleet-reconcile` 的 cadence 收敛与 `task-flow` 的「实现而非权威」声明，仍由 `paas` 仓 change `adopt-facet-work-route` 承接；7.2「挂上壹座无双触发」依赖它。
- **类型面欠账**：`packages/facet-kernel/src/index.d.ts` 的 `SUBSTRATE_ROUTES` 类型仍是旧 key（无 `work`），也不含 `KERNEL_ROUTE_SEAMS` 与本 lane 新增的 `CARD_FIELDS` / `WORK_LEDGER_FIELDS` / `attributeUsage` / `chooseBackend`。该文件不在本 lane 写入 allowlist，且本仓 CI 不对该包跑 typecheck，留作 follow-up。
- **词汇归一**：`NOT_EXECUTED_REASONS` 的 `no_executor` / `expired` 尚未写进 `openspec/specs/agent-run-ledger` 的原因闭集；archive 前需补一条 spec delta 或确认属实现细节。
- **宿主映射收敛**：`server/facet-work-cell.js:29/39` 的两张映射表目前只在宿主侧；若要让第二个宿主不必各写一份，应把它们上收为内核导出并让宿主 import。该文件不在本 lane 写入面，需先扩大 allowlist。
- 归档后核对 `openspec/specs/substrate-kernel/spec.md` 与 `substrate-kernel-package/spec.md` 的 Purpose 段是否仍写「四条路由」；若 archive 不更新 Purpose，按项目规则用一次 purpose-only 维护变更修正，不直接手改 spec。
- `/Users/chengsishi/finddata/openspec/changes/facet-work-route/` 另有一份 2026-12-08 的同名副本（tasks.md 仍是旧 worktree 的记录）。archive 前确认以哪份为准，避免拿旧证据归档。
