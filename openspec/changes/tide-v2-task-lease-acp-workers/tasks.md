# Tasks

> 纪律：每勾一项必须附 `path:line` + 复跑命令 + 真实输出（贴关键行，不写“已通过”）。能构造真红的一律先红后绿。做不动/环境缺的写 `BLOCKED` 并给解除条件。每批完成 commit + push 到 `integrate/tide`。
>
> 目标仓：`/Users/chengsishi/finddata/paas-tide`（分支 `integrate/tide`）。本 change 目录在 openspec 根仓 `ez1`，单独提交。

## 0. 基线

- [x] 0.1 `openspec validate tide-v2-task-lease-acp-workers --strict` 通过，且 `proposal.md` / `design.md` / `specs/*/spec.md` / `tasks.md` 四件套齐全。
  > 判据：命令退出码 0，输出 `Change '…' is valid`；缺任一文件时命令转红。
- [x] 0.2 实现前基线读数落 `notes/baseline.md`：`git rev-parse --short HEAD`、`node -v`、`node --test lib/wave-ledger.test.js` 的 tests/pass/fail 三个数字。
  > 判据：文件含三项真实读数与复跑命令；数字与当次终端输出一致。

## 1. 任务台账与存储级唯一（①④⑦）

- [x] 1.1 `lib/wave-ledger.js` 新增 `task_ledger` / `task_claims` / `task_events` 三表（全部 `CREATE TABLE IF NOT EXISTS`），字段至少含 `task_id / wave_id / cluster_id / change_id / repo / base_sha / branch / file_whitelist / acceptance / status / attempt / evidence_ref / lease_owner / lease_expires_at / heartbeat_at`；旧 `wave_claims` 不删、不改、不迁移。
  > 判据：临时库 `.schema` 三表列齐；旧 `wave_claims` 仍在；同一文件重复初始化两次不报错、列不重复。
- [x] 1.2 `task_claims(task_id) WHERE status='active'` 建 partial unique index。
  > 判据：同一 task 两次 active 插入，第二条抛 `SQLITE_CONSTRAINT_UNIQUE`；红证：临时移除 index 后用例转红（记录输出）。
- [x] 1.3 导出 `createTask / offerTask / claimTask / heartbeatTask / settleTask / reapStaleTasks / listTaskOffers / listTaskLedger`，全部读写同一 `fleets.db`；`task_claims` 只记 `active` 与闭集终态，终态词复用 `lib/turn-claim.js` 的 `TERMINAL_REASONS`，心跳/租约常量复用 `HEARTBEAT_MS / LEASE_MS`，不新增第二套词表。
  > 判据：`grep` 证明 wave-ledger 里没有第二份 `ok|failed|interrupted|cancelled|lease_expired` 字面量；单测覆盖 创建→offer→claim→heartbeat→settle；旧 `wave_claims` 读写用例仍绿。
- [x] 1.4 状态机封闭：`TASK_STATES` + `TASK_TRANSITIONS`，所有写入必经 `transitionTask`；非法跳步抛 `TASK_ILLEGAL_TRANSITION`。
  > 判据：`queued → running` 直接跳步被拒；每条合法边至少一例（至少 8 条）；红证：绕过 `transitionTask` 直接 UPDATE 时用例转红。
- [x] 1.5 心跳/过期/重试一次做对：心跳只延长 `active` 且 `lease_expires_at > now` 的行；过期由 `reapStaleTasks` 单向关闭为 `lease_expired`，任务回 `ready`，再领 attempt+1；迟到心跳在过期后被拒。
  > 判据：注入时钟单测覆盖 心跳→过期→重领（attempt 1→2），`reapStaleTasks` 连跑两次幂等（事件只一条）；红证：去掉 close 的 `WHERE status='active'` 后迟到心跳复活，用例转红。
- [x] 1.6 迁移可回滚：新表可空、旧表不删；`TIDE_TASK_LEDGER_DISABLED=1` 时派发不写新表，`wave_claims` 路径逐字节不变。
  > 判据：空库初始化后 `task_ledger` 0 行仍能开波；只含 `wave_*` 的旧库打开后旧用例全绿；回滚开关演练输出“dispatch=wave_claims, task_ledger rows=0”。

## 2. 并发负向与租约语义（①④）

- [x] 2.1 同一 worker 对同一 attempt 重领幂等：返回既有 claim，不新建行、不重置 `started_at`；不同 worker 领取返回结构化 `busy`（持有者 + 领取时刻）。
  > 判据：单测覆盖幂等重领与 busy 各一例；claim 行数分别为 1 与 1。
- [x] 2.2 单进程并发负向：两个 `better-sqlite3` 连接同时 `claimTask` 同一 task，必须一胜一 busy。
  > 判据：输出 `{winner, loser}` JSON 且 `select count(*) … status='active'` = 1；红证：先查后插版本在同一用例出现 2 行 active。
- [x] 2.3 双进程并发负向：`scripts/test-tide-task-claim-concurrent.mjs` 起两个 node 子进程，同时抢同一 task。
  > 判据：两个子进程各输出 claim 结果，最终 active 行数 = 1；重跑 5 次无 2 行；红证：把 index 删掉重跑，至少一次出现 2 行（记录那次输出）。
- [x] 2.4 工作台独占：`claimTask` 携带 `workbench_ref`，同一 `workbench_ref` 上第二个 active claim 被拒；与 `work-claim-lease` 的 unit/holder 字段同名同义，不自造租约字段。
  > 判据：单测两 task 同 workbench 只一胜；claim 行含 `workbench_ref/workbench_holder`，无第二套命名。
- [x] 2.5 分簇锁落到任务台账：同一 `cluster_id` + 同一 repo 上，第二个 active claim 若与在跑切片的文件白名单相交则被拒（`cluster_conflict`，带持有者与相交路径）；白名单不相交的切片可并行（design D2 / spec「分簇锁」）。
  > 判据：单测两例（相交 → `cluster_conflict` + 持有人 + `intersecting` 文件；不相交 → 两条 active 且互不阻塞）；交集纯函数覆盖精确路径 / 目录前缀 / `**` / `*`。
- [x] 2.6 读面三态可辨：`deriveTaskReadState` / `listTaskReadFace` 输出 `never_dispatched / offered / leased / running / settled / expired / blocked / undetermined`；`settled|expired` 带 `TERMINAL_REASONS` 闭集理由，判不出时给 `reason`（spec「任务级 WIP 与读面三态可辨」）。
  > 判据：单测一例五态同波不混同 + 证据 `notDeepEqual`；`ready + attempt>0 + 无 claim` 判 `undetermined / ready_without_claim_history`。

## 3. Run Card 按任务派发（②）

- [x] 3.1 任务卡生成走既有 `server/run-card-bridge.js` 的 `run-card/1`：至少携带 `wave / cluster / change / repo / base_sha / branch / file_whitelist / acceptance`；缺 `acceptance` 或 `base_sha` 拒绝入队并点名缺项，不用默认值补齐。
  > 判据：三例单测（完整卡往返、缺 acceptance 红、缺 base_sha 红）；错误信息含字段名。
- [x] 3.2 派发按任务不按岗位：`server/tide-dispatch.js` 的入口只接受任务卡/队列，不接受 role/post；`planOffers` 计算 eligible + 优先级 + WIP（容量 × 2）。
  > 判据：20 个 ready、WIP=6 时只有 6 个进入 offered，其余 queued 且读面给出原因；传 `role` 参数被拒（`TIDE_DISPATCH_TAKES_TASKS_ONLY`）。
- [x] 3.3 卡内不含执行者地址：无 agent/session/worktree 绝对路径；`assign` 为显式例外，只写“指定给谁 + 理由”，其他 worker 领取被拒并记录理由。
  > 判据：JSON 字段断言通过；assign 两 worker 竞争用例一胜一拒，事件表含拒绝理由。

## 4. ACPTaskRunner 与 worker 池（④⑤）

- [x] 4.1 `agent-runner/acp-task-runner.js` 新增 `AcpTaskRunner`：每任务一个 session key（`task:<taskId>:<attempt>`），同一 session 的 ops 走 FIFO 串行队列；`closeTask` 在 `finally` 里先排空队列、再删 session。
  > 判据：假 ACP agent 捕获 `session/new {cwd}` 与 `session/prompt`，session 数 = 任务数；两任务并发 session 不串；close 后 adapter 内无该 session，队列长度 0。
- [x] 4.2 `AcpHarnessAdapter` 增 `releaseSession(sessionId)`：删内存 session 与持久化 store 条目；未 release 时行为逐字节不变，已 release 后再 turn 必须走 `session/new` 而非 resume。
  > 判据：单测两例（release 后新建、不 release 仍 resume）；既有 `acp-resume-mcp` / `acp-usage-model` 用例仍绿。
- [x] 4.3 worker 池接线：`server/worker-slots.js` 提供外部任务占槽入口（FIFO + 槽位 + watchdog），tide 派发在 `CELL_TASK_WORKER_MAX>0` 时经池、`=0` 时串行；watchdog 到点释放槽位并结算 `interrupted`。
  > 判据：cap=2 时两任务并行、第 3 个等待；杀假 agent 后任务回 ready 且 `close_reason=interrupted`；红证：拆掉 watchdog 后槽位不释放用例转红。
- [x] 4.4 session 异常退出不得记成代码失败：`interrupted` / `lease_expired` 不进失败率分母；finally 排空 + 删 session 后进程可复用。
  > 判据：结算单测断言 `countsAsFailure(close_reason) === false`；同一 runner 连续跑 3 个任务无 session 泄漏（adapter 内 map size 回 0）。

## 5. 六岗收敛与 pack 真声明（③）

> 平台前置（独立 change，不在本变更重复实现）：`acp-skill-package-trees`、`scope-fleet-bridge-by-role`、`acp-readonly-role-tool-face`、`fd-memory-dev-domain`、`pack-memory-scope-runtime`、`pack-skill-provenance`。本组只做 pack 声明与消费侧验收。

- [x] 5.1 `fleet-packs/tide/tide-coding-roles/manifest.json`：六个 agent 真写 `resources.mcpTools`（只列本岗工具）、`resources.toolFace`（conductor=orchestrate、proposer=docs、worker=code、reviewer=review、verifier=verify、steward=merge）；实施岗 `serving.harness="claude-code"`；`skills` 内联 `tide-openspec-workflow`，六岗 `resources.skills` 收窄到该技能。
  > 状态：**DONE**（2026-12-11）。六岗 `resources.toolFace` 已写入并逐岗非空（`manifest.json:71/93/115/140/162/184`）；`--paas <本工作树>` 下 `validate_manifest.py` 绿、`check_tool_names.py` 22/22 在册。**发布顺序**：pack 门默认读的 `~/finddata/paas` 是老 checkout（只有 `serving.toolFace`），在它上面 `toolFace` 会被判 `unknown dimension`；须等本分支的 `RESOURCE_TOOL_FACES`（`lib/pack-manifest.js:629`）发布后再把这个 pack 进 registry。
  > 判据：`validate_manifest.py` 与 `check_tool_names.py` 均通过；逐岗字段非空；负例：删掉某岗 mcpTools 后检查脚本点名该岗。
- [x] 5.2 `fleet-packs/tide/tide-coding-fleet/manifest.json`：`orchestration.mode="supervisor"`，删除 5 条 handoff 边；六个权限角色保留在成员表。
  > 判据：manifest 断言 0 条 handoff、6 个成员、mode=supervisor；`validate_manifest.py` 通过；负例：加回一条 handoff 后发布门转红。
- [x] 5.3 运行时 preset 收敛为 conductor / worker / gate 三个（六个权限标签保留在 fleet 成员表）；conductor 合并必须引用 gate 证据。
  > 判据：roles pack 三个 preset 可解析；缺 gate preset 时模板校验点名缺失；conductor 无 gate 证据的合并用例被拒。
- [ ] 5.4 技能物化与缺失负例：装包后工作台 `.claude/skills/tide-openspec-workflow/SKILL.md` 存在且 frontmatter 可解析；删技能后再开波/领取被拒并点名缺失技能。
  > 状态：**PARTIAL**（2026-12-11 更新）。整树物化已在本树（`agent-runner/compose-acp.js:90` `materializeAcpWorkspace` 接受 `{body, files?, frontmatter?}` 并按树写盘），正例已可真跑：`node scripts/verify-tide-pack-facts.mjs` 的「materializeAcpWorkspace lands .claude/skills/<name>/SKILL.md」+「frontmatter parses」两条 `pass: true`（临时目录真写盘）。**仍缺**：缺技能时 `agent-runner/compose-acp.js:201` 抛的是通用 `Error`（消息点名 skillPath），没有 `MISSING_SKILL` 错误码，5.4 的负例判据无法按码断言。解除条件：在 `compose-acp.js:201` 给该 throw 挂 `code: "MISSING_SKILL"`（平台文件，不在本 change 命名范围内），再补负例单测。
  > 判据：`materializeAcpWorkspace` 临时目录真实验证（路径 + frontmatter 输出）；负例单测断言 `MISSING_SKILL`。
- [x] 5.5 逐岗工具面矩阵：roles manifest 按 `notes/role-tooling-research.md` 写 conductor/proposer/worker/reviewer/verifier/steward 的 `resources.mcpTools` 与 `resources.skills`；逐岗 `effectiveMcpTools` 与矩阵一致。
  > 状态：**DONE**（2026-12-11）。`effectiveMcpTools` 的平台实现在本树（`lib/pack-manifest.js:857`），消费侧不再缺；`server/tide-topology.test.js:205` 逐岗断言「effective == declared」（六岗全等，reviewer 无 `memory_write_page`），`:220` 断言六档内置面各有其 deny 集。
  > 判据：`validate_manifest.py` + `check_tool_names.py` 通过；负例：给 worker 加 `fleet_apply` 后检查脚本点名。
- [x] 5.6 逐岗内置工具面：六岗按 5.1 的 `resources.toolFace` 消费 `acp-readonly-role-tool-face` 的物化结果；验证 reviewer 的 Edit/Write/git push 被拒、proposer 只写 `openspec/changes/**`、conductor/steward 不写代码、worker 完整。
  > 状态：**DONE**（2026-12-11）。平台侧已在本树：`agent-runner/harness/acp-config-dir.js:228` `TOOL_FACE_RULES`、`:254` `toolFaceRules`，`composeDescriptor` 把 `resources.toolFace` 落 `descriptor.toolFace`（`lib/agent-serving.js:550`）。本包：六岗声明 face 后，`server/tide-topology.test.js:220` 逐档断言 deny 集 —— reviewer/verifier/conductor/steward 拒 `Edit`/`Write`/`NotebookEdit`，除 steward 外不得 `git push`，proposer 只 allow `Edit(openspec/changes/**)` 且 deny 五个代码目录，worker `{allow:[],deny:[]}`。
  > 判据：平台变更 `acp-readonly-role-tool-face` 的 3.1–3.3 通过；本包只验六岗档位与读面 `toolFace` 一致。
- [x] 5.7 桥行逐岗裁剪：消费 `scope-fleet-bridge-by-role` 的桥行 filter；本包只在 `resources.mcpTools` 声明 worker/reviewer/verifier 的 `report_status`/`escalate`，conductor 的只读舰队三件，`fleet_apply` 不进任何执行岗。
  > 状态：**DONE**（2026-12-11），**通道与原文不同，理由在下面**。桥行 filter 在 `agent-runner/fleet-bridge-rows.js:95`（`DEFAULT_ROLE_TOOLS`）、`:166`（`roleServerFilter`）、`:186`（`fleetBridgeTrimmedServers`）、`:255`（`effectiveFleetAllowedTools`）；本轮补的是**消费侧认声明**：`:277` 在角色默认表之前读 `descriptor.toolFace`，`:203` 把 `merge` 归 `steward`（原归 conductor，会把 `dispatch_post` 与 architect 读面漏给主理人）。
  > **为什么不是 `resources.mcpTools['fleet']`**：桥是 runner 注入的行，不是 pack 的连接；`lib/pack-manifest.js:2617` 要求 `mcpTools` 的键必须是 pack 自己 `mcpServers` 里声明过的 server，而给 pack 加一条 `fleet` 连接既与注入行重复挂载、又把别人的连接写成本包的声明。`resources.toolFace` 才是 D10 指定的声明通道，桥面按它收窄：worker=`code`→只 `fleet`，conductor=`orchestrate`→两行且仅 architect 只读三件。
  > 判据：平台变更 3.1–3.3 通过；本包 `effectiveMcpTools` 与矩阵一致；worker 调 `fleet_apply` 被拒。
- [ ] 5.8 浏览器与真身份：声明 `playwright` 子集（worker 交互、reviewer 只读、verifier 交互但禁 `browser_evaluate`/`browser_run_code`）；验证 `BROWSER_CDP_ENDPOINT` 或 `request_input` 登录路径；lane 缺失时 verifier 报 `BROWSER_NOT_WIRED`。
  > 状态：**BLOCKED_EXTERNAL**：playwright 子集与 `BROWSER_NOT_WIRED` 依赖浏览器 lane + 桥行 filter，本变更未声明/未接线。解除条件：lane 可用且 filter 合入后三岗 effectiveMcpTools 各含/不含目标子集，lane off 时 verifier 不产出 pass。
  > 判据：三岗 `effectiveMcpTools` 各含/不含 playwright 子集；lane off 时 verifier 负例断言 `BROWSER_NOT_WIRED`，不产出 pass。
- [ ] 5.9 ACP 技能包补全：消费 `acp-skill-package-trees` 的整树物化；本包只验证带 `files` 的 vendor 技能在 ACP 工作台逐字节落地（`webapp-testing` 的 `scripts/with_server.py` + `references/` + `examples/`），不在本变更重写 `materializeAcpWorkspace`。
  > 状态：**BLOCKED_EXTERNAL**：整树物化依赖 `acp-skill-package-trees`；本变更只内联单文件技能，不重写 `materializeAcpWorkspace`。解除条件：平台 3.2 合入后 `webapp-testing` 的 `scripts/with_server.py`+`references`+`examples` 逐字节落地，`python scripts/with_server.py --help` 可执行。
  > 判据：平台变更 3.2 通过；本包安装后 `python scripts/with_server.py --help` 可执行；`../`、`SKILL.md` 同名、超 64 文件三个负例由平台变更覆盖。
- [ ] 5.10 选包与 vendor：按 `notes/open-source-skill-packs.md` 挑文本技能（`brainstorming`/`writing-plans`/`test-driven-development`/`systematic-debugging`/`requesting-code-review`/`verification-before-completion`/`finishing-a-development-branch`/`dispatching-parallel-agents`），pin commit、保留 license 头；`webapp-testing` 等 5.9 通过后再进。
  > 状态：**BLOCKED_EXTERNAL**：vendor 选包依赖 5.9 整树物化与 license/pin 流程；本变更未引入 vendor 技能。解除条件：5.9 通过后按 `notes/open-source-skill-packs.md` 逐个 pin commit、保留 license 头，并验证 `skills[].files`。
  > 判据：每个 vendor 技能在 `notes` 里有来源 commit + license；第一刀 `skills[].files` 为空；`webapp-testing` 的 `scripts/with_server.py` 在 5.9 后逐字节落地。
- [ ] 5.11 记忆声明：roles/fleet pack 声明 `memory.store.home=member`、`read.scope=own+shared`、`schema.key_by=wave`；conductor/steward `write.authority=shared`，worker/reviewer/verifier `private`；波次决议/gate 证据索引写 shared `tide/<wave>`，执行史写 own；依赖 `fd-memory-dev-domain` 与 `pack-memory-scope-runtime`。
  > 状态：**BLOCKED_EXTERNAL**：记忆 scope 依赖 `fd-memory-dev-domain` 与 `pack-memory-scope-runtime`；本包只保留 fd-memory 工具面，未声明 store/read/write authority。解除条件：两平台变更 3.x/5.x 合入后 conductor 写 shared 成功、worker 写 shared 403，按 wave 召回不混波。
  > 判据：两个平台变更 3.x/5.x 通过；conductor 写 shared 成功、worker 写 shared 403；按 wave 召回跨 change 命中、不混入别的 wave。

## 6. 确定性 gate 与审核独立

- [x] 6.1 gate runner 先跑机器判据：CI 状态、探针/端点、文件白名单、`openspec validate --strict`；`unknown` 不折算 `pass`。
  > 判据：四类判据各一红一绿用例；`unknown` 用例断言结果非 pass 且带原因。
- [x] 6.2 审核/验证用独立 attempt，读实施证据与分支，不占实施工作台；实施 session 不能写审核结论。
  > 判据：审核 attempt ≠ 实施 attempt；实施 session 写审核结论被拒（`REVIEW_REQUIRES_SEPARATE_ATTEMPT`）。

## 7. 真机对照与回滚验收（⑥⑦）

- [x] 7.1 单任务直跑对照：同一任务分别经 tide 派发与本机 runner 手跑（`agent-runner-c` 或本地 dsh），结果（退出判定 + 产物 + 证据引用）一致。
  > 判据：两条命令 + 两份真实输出贴 `notes/real-machine.md`；差异逐项列出（应为空）。
- [x] 7.2 重复派发被存储层拒：对同一 task 再派一次，必须收到 busy/唯一约束错误，不产生第二条 active claim。
  > 判据：真机输出含 `SQLITE_CONSTRAINT_UNIQUE` 或结构化 `busy`；`active` 行数 = 1。
- [x] 7.3 过期回收后重派 attempt+1：杀持有者/停心跳，过租约上限后 `reapStaleTasks` 回收，再派发成功且 `attempt` 从 N 变 N+1。
  > 判据：真机输出含 expired 事件、ready 状态、新 claim attempt=N+1；事件表两条（claim/expired）。
- [x] 7.4 回滚演练：`TIDE_TASK_LEDGER_DISABLED=1` 下旧 `wave_claims` 波次全流程可跑；新表保留只读；回滚后不丢旧数据。
  > 判据：回滚命令 + 输出；旧波次 claim/release 成功；`task_ledger` 行数不变。

## 8. 收口

- [x] 8.1 测试清单与数字：每条改动对应的测试文件、`node --test …` 的 tests/pass/fail，全部贴进 `notes/acceptance.md`。
- [x] 8.2 勾选分布：按组统计 已完成 / BLOCKED / 未做，BLOCKED 逐条写解除条件。
- [x] 8.3 `openspec validate tide-v2-task-lease-acp-workers --strict` 复跑通过，且 `git status` 只含本 change 与本批源码。

## 9. 证据索引

| ID | 证据（path:line / 命令 / 真实输出） |
|---|---|
| 0.1 | `openspec validate tide-v2-task-lease-acp-workers --strict` → `Change ... is valid`，exit 0 |
| 0.2 | `notes/baseline.md:3-5`：HEAD `3ea3e6f6e`、node `v26.13.0`、wave-ledger 18/18/0 |
| 1.1 | `lib/wave-ledger.js:620` 三表；`node --test lib/task-ledger.test.js` → 11 tests/pass 11（含旧表不删+重复初始化） |
| 1.2 | `lib/wave-ledger.js:667` partial unique index；`lib/task-ledger.test.js:139` 第二条 active 插入 → `SQLITE_CONSTRAINT_UNIQUE` |
| 1.3 | `lib/wave-ledger.js:28` import `TERMINAL_REASONS/LEASE_MS/countsAsFailure`；`grep -nE '\["ok", "failed", "interrupted"' lib/wave-ledger.js` → none |
| 1.4 | `lib/wave-ledger.js:607` `TASK_TRANSITIONS`；`lib/task-ledger.test.js:203` `leased → done` → `TASK_ILLEGAL_TRANSITION` |
| 1.5 | `lib/wave-ledger.js:1009` heartbeat、`:1091` reap；`lib/task-ledger.test.js:219` attempt 1→2 + 迟到心跳拒 + reap 幂等 |
| 1.6 | `lib/wave-ledger.js:86/190` 回滚开关；`node scripts/test-tide-ledger-rollback.mjs` → `rolledBack.wave_claims=1/task_claims=0`、`waveRowIntact=true` |
| 2.1 | `lib/wave-ledger.js:896` claimTask；`lib/task-ledger.test.js:180` 同 agent 幂等 / 异 agent `busy` |
| 2.2 | `lib/task-ledger.test.js:139` 双 active raw insert 第二拒；`node scripts/test-tide-task-claim-concurrent.mjs` → 5 轮 `active=1` |
| 2.3 | `node scripts/test-tide-task-claim-concurrent.mjs` → 5 轮一胜一 busy；删 index 红证 `active=2` |
| 2.4 | `lib/wave-ledger.js:669` workbench partial index；`lib/task-ledger.test.js:279` 同 workbench 只一胜 |
| 2.5 | `lib/wave-ledger.js:678/683` 白名单交集纯函数、`:1275` claim 分簇锁；`lib/task-ledger.test.js:399/436`；`node --test lib/task-ledger.test.js` → 17/17 |
| 2.6 | `lib/wave-ledger.js:1116/1147` 读面派生；`lib/task-ledger.test.js:446` 五态不混同 → 17/17 |
| 3.1 | `server/tide-task-card.js:23` run-card/1、`:80` prompt；`node --test server/tide-dispatch.test.js` → 9 tests/pass 9（缺 acceptance/base_sha 拒绝） |
| 3.2 | `server/tide-dispatch.js:36` planOffers、`:93` dispatchTask；dispatch 用例 :108 20 待派→6 offered、:172 role 拒 `TIDE_DISPATCH_TAKES_TASKS_ONLY` |
| 3.3 | `server/tide-dispatch.test.js:187` assign 一胜一拒；卡片 JSON 无 session/worktree |
| 4.1 | `agent-runner/acp-task-runner.js:16/73/95`；`node --test agent-runner/acp-task-runner.test.js` → 4 tests/pass 4（FIFO/并行隔离） |
| 4.2 | `agent-runner/harness/acp.js` `releaseSession`+`#forgetSession`；`acp-task-runner.test.js:115` release 后同 key 走 `session/new` |
| 4.3 | `server/worker-slots.js:1198` runExternalInSlot；`node --test server/tide-slot.test.js` → 3 tests/pass 3（cap/FIFO/watchdog/drain） |
| 4.4 | `lib/wave-ledger.js:1080` `countsAsFailure`；`server/tide-dispatch.test.js:202` interrupted→ready→重派 attempt+1 |
| 5.2 | `fleet-packs/tide/tide-coding-fleet/manifest.json:208-209` mode supervisor + edges []；`node --test server/tide-topology.test.js` → 6 tests/pass 6（6 成员/0 handoff） |
| 5.3 | `server/tide-topology.js:23` 三 preset 覆盖六岗、`:56` 校验、`:80` 合并 gate；`server/tide-gate.test.js:17` 全量通过 |
| 6.1 | `server/tide-gate.js:22` runTideGate；`node --test server/tide-gate.test.js` → 9 tests/pass 9（四类红绿 + unknown 非 pass） |
| 6.2 | `server/tide-gate.js:128` assertReviewAttempt；gate 测试末例 → 同 attempt `REVIEW_REQUIRES_SEPARATE_ATTEMPT`、worker `REVIEW_REQUIRES_GATE_LANE` |
| 7.1 | `node scripts/test-tide-real-runner.mjs` → manual/tide token 均 `TIDE-ECHO-OK-42`、task done、`openSessionsAfterRun=[]`；见 `notes/real-machine.md` |
| 7.2 | 同脚本 duplicate → 败者 `busy` + `SQLITE_CONSTRAINT_UNIQUE`、`runnerCalls=1`、final done |
| 7.3 | 同脚本 stale → claim 1 → `lease_expired` → ready → claim 2（attempt=2） |
| 7.4 | `node scripts/test-tide-ledger-rollback.mjs` → 回滚下旧 claim/release 写 `wave_claims`、`task_*` 0 行；drop 新表后旧行仍可读 |
| 8.1 | `notes/acceptance.md` 测试矩阵：7 文件 60/60/0 + 3 脚本 |
| 8.2 | `notes/acceptance.md` 分布：30 DONE / 2 PARTIAL / 7 BLOCKED_EXTERNAL（含解除条件） |
| 8.3 | `openspec validate ... --strict` → valid；收口 `git status` 见 `notes/acceptance.md` |

## 10. 本工作树复验（`tide/consume4` @ `67c5e380d`，2026-12-10）

> §9 是上游 `integrate/tide` 那次运行的坐标。代码随分支进入本工作树后文件变长，行号已漂移（例：三表在 `:648/:676/:707`，不再是 `:620`）。本节是**本树**的复跑证据：不改任何源码即全绿 —— 结论是「实现已在本树成立」，不是「本轮补齐」。
>
> 本树是干净工作树（无 `node_modules`），复跑前软链一次即可；`.gitignore:6` 已忽略该路径：`ln -s ../paas-tide/node_modules node_modules`。

### 10.1 七个单测文件

```bash
node --test lib/task-ledger.test.js lib/wave-ledger.test.js server/tide-dispatch.test.js \
  server/tide-slot.test.js agent-runner/acp-task-runner.test.js \
  server/tide-gate.test.js server/tide-topology.test.js
```

真实输出：`tests 67 / pass 67 / fail 0 / cancelled 0 / skipped 0`（`duration_ms 961.342041`）。

| 文件 | tests/pass/fail | 本树锚点 |
|---|---|---|
| `lib/task-ledger.test.js` | 14 / 14 / 0 | `lib/wave-ledger.js:648` `task_ledger` · `:676` `task_claims` · `:707` `task_events` · `:697` active 唯一索引 · `:699` workbench 唯一索引 · `:968` `createTask` · `:1130` `claimTask` · `:1243` `heartbeatTask` · `:1338` `settleTask` · `:1457` `reapStaleTasks` |
| `lib/wave-ledger.test.js` | 18 / 18 / 0 | 旧簇级台账无回归（`lib/wave-ledger.js:135` `wave_claims` 原样保留） |
| `server/tide-dispatch.test.js` | 10 / 10 / 0 | `server/tide-task-card.js:216` 构建、`:237` 缺 acceptance 拒、`:241` 缺 base_sha 拒 · `server/tide-dispatch.js:53` `planOffers`、`:46` `TIDE_DISPATCH_TAKES_TASKS_ONLY`、`:363` `dispatchTask` |
| `server/tide-slot.test.js` | 3 / 3 / 0 | `server/worker-slots.js:1275` `runExternalInSlot`（FIFO/槽位/watchdog/drain） |
| `agent-runner/acp-task-runner.test.js` | 4 / 4 / 0 | `agent-runner/acp-task-runner.js:41` `AcpTaskRunner`、`:58` `sessionKey`、`:172` `closeTask` · `agent-runner/harness/acp.js:897` `releaseSession` |
| `server/tide-gate.test.js` | 9 / 9 / 0 | `server/tide-gate.js:69` `runTideGate`、`:195` `assertMergeAllowed`、`:312` `assertReviewAttempt`、`:25` 四判决（`unknown` 独立） |
| `server/tide-topology.test.js` | 9 / 9 / 0 | `server/tide-topology.js:26` 三 preset、`:107` `validateTideTopology` |

### 10.2 脚本与门

| 命令 | 真实输出 |
|---|---|
| `node scripts/test-tide-task-claim-concurrent.mjs` | `green: true`；5 轮 `active` = `1,1,1,1,1`，每轮败者 `code:"busy"` 且 `holder` 指名胜者；红证块 `{"mode":"raw-no-index","red":true,"active":2}` |
| `node scripts/test-tide-ledger-rollback.mjs` | 回滚态 `task_ledger/task_claims/task_events = 0` 而 `wave_claims = 1`；重开新表后 `task_ledger = 1`；`waveRowIntact: true` |
| `node scripts/test-fleet-bridge-by-role.mjs` | `tests 16 / pass 16 / fail 0`，含 `worker gets fleet, NOT fleet-architect (fleet_apply is unreachable)` 与 spawn 级 `a worker's dsh home mounts only the fleet row` |
| `node scripts/verify-tide-pack-facts.mjs` | `exit 0`、`failed: 0`；另留一条 5.4 note：缺失技能**会** fail-loud，但抛的是通用 `Error`，无 `MISSING_SKILL` 错误码 |
| `openspec validate tide-v2-task-lease-acp-workers --strict` | `Change 'tide-v2-task-lease-acp-workers' is valid`，`exit 0` |

`openspec validate` 额外打印一条 INFO：`tide-coding-fleet: target spec does not exist; only ADDED requirements are allowed for new specs`。原因是权威 spec 在 openspec 主仓（`~/finddata/openspec/specs/tide-coding-fleet/spec.md` 存在），本树的 `openspec/` 是 change 复制件；`--strict` 仍 `exit 0`，归档应在主仓做。

### 10.3 复验出的状态修正

- **5.7 的「filter 未实现」已过时**（已改 PARTIAL，见该条状态行）。
- **7.1–7.3 在本树不可复跑（BLOCKED_ENV）**：`scripts/verify-tide-real-runner.mjs:29` 要求 `TIDE_ACP_BIN`，本机实测 `Error: TIDE_ACP_BIN missing: /tmp/tide-acp/node_modules/.bin/claude-code-acp`。解除条件：装 `claude-code-acp` 且 `~/.claude/settings.json` 带可用凭据后复跑；历史证据仍见 `notes/real-machine.md`。
- **脚本名已改**：§9 / §7 写的 `scripts/test-tide-real-runner.mjs` 按 `a61e8ce2b` / `4ee32ec20` 改名为 `scripts/verify-tide-real-runner.mjs`（移出单测池），本树只有后者。

## 11. 第 2 轮补齐（2026-12-10，`tide/consume4` @ `67c5e380d`）

> 第 1 轮的结论是「实现已在树内成立」；本轮复查 spec delta 时发现两处**只写了 MUST、没有对应实现/用例**的条款，补为 2.5 / 2.6。仍未提交（tide gate 结算本轮）。

### 11.1 红证（实现前）

```bash
node --test lib/task-ledger.test.js
```

真实输出（节选）：

```
✖ ⑪ 分簇锁：同簇文件相交的切片不得并行… AssertionError [ERR_ASSERTION]: intersecting slices in one cluster must not run in parallel
✖ ⑪ 白名单交集：精确路径 / 目录前缀 / 通配  TypeError [Error]: taskWhitelistIntersection is not a function
✖ ⑫ 读面三态：never_dispatched / offered / running / expired / settled 不混同  TypeError [Error]: listTaskReadFace is not a function
ℹ tests 17
ℹ pass 14
ℹ fail 3
```

### 11.2 绿证（实现后）

| 命令 | 真实输出 |
|---|---|
| `node --test lib/task-ledger.test.js` | `tests 17 / pass 17 / fail 0`（`duration_ms 382.616375`） |
| `node --test lib/task-ledger.test.js lib/wave-ledger.test.js server/tide-dispatch.test.js server/tide-slot.test.js agent-runner/acp-task-runner.test.js server/tide-gate.test.js server/tide-topology.test.js` | `tests 70 / pass 70 / fail 0`（`duration_ms 1103.034209`；基线 67 + 本轮 3） |
| `node --test server/tide-conductor.test.js server/tide-conductor-loop.test.js server/tide-dispatch-supervisor.test.js server/workbench/index.test.mjs` | `tests 32 / pass 32 / fail 0`（相邻读面/派发回归） |
| `node scripts/test-tide-task-claim-concurrent.mjs` | `green: true`；5 轮 `active` 全 `1`；红证块 `{"red":true,"active":2}` 不变 |
| `node scripts/test-tide-ledger-rollback.mjs` | `ok: true`、`waveRowIntact: true`；回滚态 `wave_claims=1 / task_* = 0` |
| `openspec validate tide-v2-task-lease-acp-workers --strict` | `Change 'tide-v2-task-lease-acp-workers' is valid`，`exit 0`（INFO 同上） |

### 11.3 本轮改动

| 文件 | 位置 | 内容 |
|---|---|---|
| `lib/wave-ledger.js` | `:678-704` | `taskWhitelistIntersection`：精确路径 / 目录前缀 / `**` / `*` 的纯函数交集，报告具体相撞路径 |
| `lib/wave-ledger.js` | `:1275-1302` | `claimTask` 分簇锁：同 `cluster_id` + 同 repo 的 active 切片白名单相交 → `cluster_conflict`（带 `holder` 与 `intersecting`），不插 claim 行 |
| `lib/wave-ledger.js` | `:1109-1172` | `deriveTaskReadState` / `listTaskReadFace`：八态读面（含 `never_dispatched` / `expired` / `undetermined`），`settled|expired` 复用 `TERMINAL_REASONS` |
| `lib/task-ledger.test.js` | `:399-478` | 三个用例：分簇锁正负例、交集纯函数、读面五态不混同 + 判不出带原因 |

未变：7.1–7.3 仍是 `BLOCKED_ENV`（缺 `TIDE_ACP_BIN`），5.4 / 5.6 / 5.8–5.11 仍是平台前置，解除条件同 §10.3 与该条状态行。


## 12. 第 3 轮：pack 真声明（2026-12-11，`tide/lease-roles` @ `0b79fed55`）

> 复跑前置：本工作树无 `node_modules`，`ln -s ../paas-tide/node_modules node_modules`（`.gitignore:6` 已忽略）。
> **Node 必须 ≥ 26**：`better-sqlite3` 的 ABI 在 v20 下 `SIGSEGV`（`node --test lib/task-ledger.test.js` 直接 `signal: 'SIGSEGV'`），换 `/opt/homebrew/bin/node`（v26.13.0）即绿。
> 本轮把 §8.2 的 5.1/5.5/5.7 三条 PARTIAL 与 5.6 一条 BLOCKED_EXTERNAL 做成 DONE；5.4 由 BLOCKED_EXTERNAL 降为 PARTIAL（正例可真跑，缺 `MISSING_SKILL` 码）。

### 12.1 本轮改动

| 文件 | 位置 | 内容 |
|---|---|---|
| `fleet-packs/tide/tide-coding-roles/manifest.json` | `:71/93/115/140/162/184` | 六岗 `resources.toolFace` = orchestrate / docs / code / review / verify / merge（D10 的声明通道） |
| `agent-runner/fleet-bridge-rows.js` | `:203` | `TOOL_FACE_ROLES.merge` 由 `conductor` 改 `steward`：主理人不该拿 `dispatch_post` 与 architect 读面 |
| `agent-runner/fleet-bridge-rows.js` | `:277` | `effectiveFleetAllowedTools` 在角色默认表之前读 `descriptor.toolFace`（声明优先于兜底） |
| `server/tide-topology.test.js` | `:192/205/220/248` | 六岗 face 声明、`effectiveMcpTools` 恒等、六档 deny 集、unknown face 拒绝 |
| `scripts/test-fleet-bridge-by-role.mjs` | `:435/445/463/476/487` | pack 驱动的桥面：六岗矩阵、worker 只挂 `fleet`、`fleet_apply` 不可达、conductor 只读三件 |

**为什么 5.7 走 `toolFace` 而不是 `mcpTools['fleet']`**：`lib/pack-manifest.js:2617` 要求 `mcpTools` 的键必须是 pack 在 `mcpServers` 里声明过的 server；给 pack 加一条 `fleet` 连接会与 runner 注入的桥行重复挂载，也把别人的连接写成本包的声明。桥面按 D10 指定的 `resources.toolFace` 收窄，效果等价且不越权。

### 12.2 红证（先红后绿）

```text
# (1) 拆掉 effectiveFleetAllowedTools 里的 toolFace lookup
✖ pack: the declared face — not the role name — decides the bridge face
✖ pack: worker mounts fleet only — fleet_apply is not reachable
✖ pack: every non-conductor label is free of fleet_apply/fleet_draft
✖ pack: conductor keeps exactly the read-only architect three
ℹ tests 21 / pass 17 / fail 4

# (2) 拆掉 worker 的 resources.toolFace 声明
✖ pack: all six permission labels declare the duty matrix's toolFace
（另 3 条同上）
ℹ tests 21 / pass 17 / fail 4
```

两次都在改回后复跑回 `21 / 21 / 0`。

### 12.3 绿证

| 命令 | 真实输出 |
|---|---|
| 七个单测文件（§10.1 同款命令） | `tests 80 / pass 80 / fail 0`（基线 76 + 本轮 4） |
| `node --test scripts/test-fleet-bridge-by-role.mjs` | `tests 21 / pass 21 / fail 0`（基线 16 + 5） |
| `node --test scripts/test-tool-face.mjs` | `12 / 12 / 0` |
| `node --test scripts/test-pack-tool-declaration-coherence.mjs` | `9 / 9 / 0` |
| `node --test scripts/test-preset-pack-bridge.mjs` | `6 / 6 / 0` |
| `python3 tooling/validate_manifest.py --paas <本树> tide/tide-coding-roles/manifest.json` | `✓ manifest.json (skills 1 / mcp 1 / agents 6)`，exit 0 |
| `python3 tooling/check_tool_names.py tide/tide-coding-roles/manifest.json` | `已核工具名 22 个，不在册 0 个` + `✅ 全部在册` |
| `openspec validate tide-v2-task-lease-acp-workers --strict` | `Change '…' is valid`，exit 0（INFO 同 §10.2） |

**发布顺序（硬约束）**：pack 门默认 validator 是 `~/finddata/paas`（老 checkout，只认 `serving.toolFace`），
在它上面本轮 manifest 判红 —— `agent resources has unknown dimension 'toolFace' (only skills, mcpServers, mcpTools)`。
`--paas` 指到本树即绿。所以这个 pack 必须等本分支的 `RESOURCE_TOOL_FACES`（`lib/pack-manifest.js:629`）发布后再进 registry。

### 12.4 勾选分布（本轮末）

- DONE：**36**（0.1–0.2、1.1–1.6、2.1–2.6、3.1–3.3、4.1–4.4、5.1–5.3、5.5–5.7、6.1–6.2、7.1–7.4、8.1–8.3）
- PARTIAL：**1**（5.4：整树物化与正例已真跑，缺 `MISSING_SKILL` 错误码）
- BLOCKED_EXTERNAL：**4**（5.8 `BROWSER_NOT_WIRED` 未实现 —— `grep -rn BROWSER_NOT_WIRED lib server agent-runner scripts` 无命中；5.9/5.10 vendor 整树与 license/pin；5.11 记忆作用域运行时）
- 合计 41；7.1–7.3 仍需 `TIDE_ACP_BIN`（BLOCKED_ENV，历史证据见 §9 / `notes/real-machine.md`）。
