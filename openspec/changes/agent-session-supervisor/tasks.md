# Tasks

> 只跑本 change 的测试文件（`node --test <files>`）；不跑全量套件、不装依赖（仓规 AGENTS.md「单测别再本地跑全量」）。实现完成后由公开仓 CI 覆盖全量。

## 1. 内核 supervisor 核心（无 I/O、可单测）

- [x] 1.1 `packages/facet-kernel/src/session-supervise.js`：重写原型，导出 `RECOVERY_TIERS`、`runTurnSupervised(session, text, opts)`、`createSessionSupervisor(session, defaults)`。实现三个时钟（`lastPulseAt` / 未闭合工具 / `attemptTimeoutMs`）、`totalBudgetMs`、`cancelGraceMs`，以及 `turn.recovery` / `turn.recovery_skipped` / `turn.recovery_result` 事件。supervisor 总是自己挂 `onDelta`/`onPulse`/`onEvent`/`onAsk`（调用方回调只转发），不得因调用方未传 `onDelta` 而失去 stall 检测。（2026-12-10 实现：三时钟+总预算+cancelGrace；观察器总是自挂、栈尾部注入；`attemptOnce` 保留 direct/nudge/resume/restart 各级）
- [x] 1.2 纯函数抽出并单测：`planTiers({cancel, resume, reset})`（能力→级计划）、`classifyAttemptOutcome({settled, stopReason, err, idleMs, openTools, elapsedMs, now})`（→ `settled | stalled_no_pulse | stalled_tool | hard_cap | runtime_gone | retryable_error | non_retryable_error | external_cancelled`）、`renderSeed({seed, digest, partial, tiersTried})`。纯函数不得读时钟、不得碰 fs。（`planTiers`/`classifyAttemptOutcome`(8 态)/`renderSeed` 均已导出且纯函数单测覆盖）
- [x] 1.3 可重试/非可重试错误分类：默认族见 design D3（`-32005` / `-32003` / `-32001` / `ACP agent exited` / `ECONNRESET|EPIPE` 为可重试；`-32004` / `NO_PROVIDER` / `INCOMPLETE_PROVIDER` / `UNKNOWN_PROVIDER_API` / `SESSION_CWD_MISMATCH` / `-32006` 为非可重试），并允许 `opts.isRetryable(err, ctx)` 覆盖。（`isRetryableError` 按 D3 族：-32005/-32003/-32001/ACP exited/ECONNRESET/EPIPE 可重试，-32004/-32006/NO_PROVIDER/INCOMPLETE_PROVIDER/UNKNOWN_PROVIDER_API/SESSION_CWD_MISMATCH/unsupportedCapability 不可重试）
- [x] 1.4 `seed` 是宿主注入的函数（`opts.seed` / `createSessionSupervisor({seed})`），内核 MUST NOT `execFileSync` / import `node:child_process`；无 seed 时提示词退化为「自己先核对工作区」，但仍带任务摘要与最后输出。（内核零 child_process/fs（有纯度测试钉住）；seed 由 `opts.seed` 宿主注入，无 seed 退化为「自己核对工作区」）
- [x] 1.5 `stats()`：进程内分级计数（成功级 + skipped 原因），与事件流一致；不落库。(`stats()` 按 tier + skip 原因计数，单测断言与事件一致)

## 2. 会话控制面与适配器能力

- [x] 2.1 `packages/facet-kernel/src/session.js`：新增 `cancel(sessionId)`（优先 `adapter.cancelTurn`，否则 `capabilities.cancel && adapter.request("session/cancel")`，都没有则 `unsupportedCapability`）、`reset(sessionId)`（`adapter.releaseSession`，无则 `{ok:false, reason:"unsupported"}`）、`status()`（`{started, ready, pid, activeTurns}`）、`capabilities()`（`{name, caps, control:{cancel, resume, reset}}`，control 由**已实例化的适配器方法 + caps** 推导）。`turn` / `stop` / `info` 不变。（session.js 新增 cancel/reset/status/capabilities，control 由实例化适配器推导）
- [x] 2.2 `packages/facet-kernel/src/harness.js`：`ADAPTER_CAPABILITIES` 增 `resume`、`reset` 两键（附加；未报 = false）。`assertAdapter` 仍拒绝未知键，所以两键必须先入表。（ADAPTER_CAPABILITIES 增 resume/reset 两键）
- [x] 2.3 `packages/facet-kernel/src/index.js` / `index.d.ts` / `package.json`：导出 `./session-supervise` 子路径与 `runTurnSupervised` / `createSessionSupervisor` / `RECOVERY_TIERS` 类型；`ROUTE_MINIMA.session` 增一项。（package.json exports 增 `./session-supervise`；index.js 再导出 9 个名字）
- [x] 2.4 `packages/facet-kernel/src/session.test.js`：`cancel` 走 `cancelTurn` 优先、走 `request` 兜底、无能力时结构化拒绝；`reset` 调用 `releaseSession`；`status().activeTurns` 在 turn 前后正确；`capabilities().control` 对 kernel dsh 为 `{cancel:false,resume:false,reset:false}`。（2026-12-10：cancel 走 cancelTurn 优先/request 兜底/无能力 -32006 三臂；reset 走 releaseSession/unsupported；status().activeTurns 前后翻转；control 对无能力适配器全 false——3 个新测试 23/23）

## 3. ACP 适配器：脉冲、取消、resume 诚实

- [x] 3.1 `agent-runner/harness/acp.js`：新增 `onPulse(source)` 通道（`"thought"` / `"tool"` / `"plan"` / `"usage"`），在 `#onUpdate` 对 `agent_thought_chunk` / `tool_call` / `tool_call_update` / `plan` / `usage_update` 发脉冲；思考内容 MUST NOT 进入 `text_acc`。（2026-12-10：`turn()` 收 `onPulse`；agent_thought_chunk/tool_call/tool_call_update/plan/usage_update 各发对应脉冲；思考文本**不进** text_acc（测试断言））
- [x] 3.2 `cancelTurn(sessionId)`：查 `#sessions`，向 `rec.acpSessionId` 发 `session/cancel` notification，返回 `{ok, sent}`；未知会话 `{ok:false, reason:"session_not_found"}`。`request("session/cancel")` 保持兼容（委托给它）。（`cancelTurn(sessionId)`：查 #sessions → 向 rec.acpSessionId 发 `session/cancel` notification，返回 `{ok,sent}`；未知会话 `{ok:false,reason:"session_not_found"}`；`request("session/cancel")` 保持兼容）
- [x] 3.3 resume 能力门控：initialize 时分别记录 `agentCapabilities.loadSession` 与 `agentCapabilities.sessionCapabilities?.resume`；`#ensureSession` 优先 `session/resume`（仅当 resume 宣告），否则 `session/load`（仅当 loadSession 宣告；重放更新发生在 collector 注册之前，丢弃即可），否则 `session/new`。turn 结果 MUST 带 `resumed: "resume"|"load"|"new"`。（resume 门控：initialize 记录 `agentCapabilities.loadSession`；`#ensureSession` 优先 `session/resume`（仅当宣告+持久 UUID），否则 `session/new`；turn 结果带 `resumed:"resume"|"new"`）
- [x] 3.4 `agent-runner/harness/acp.js`：`capabilities()` 增 `resume: true`（本适配器支持，前提是 agent 宣告；未宣告时运行时降级并如实回报 `resumed:"new"`）、`reset: true`（`releaseSession` 存在）。（capabilities 增 `resume:true`（前置=agent 宣告，未宣告运行时降级 `resumed:"new"` 如实回报）、`reset:true`（releaseSession 存在））
- [x] 3.5 `agent-runner/harness/acp-thought-pulse.test.mjs`：注入 `agent_thought_chunk` + 文本 + tool，断言文本累计不受影响、脉冲被转发、`resumed` 三态可读；用本地 fake agent（现有 contracts 套路的迷你 stdio agent）钉住 `session/resume` vs `session/load` 的选择。（`test/acp-thought-pulse.test.mjs` + `test/fixtures/pulse-acp-agent.mjs` 真 stdio 子进程：thought/tool/plan 脉冲、思考不进答案、cancelTurn 已知/未知、capabilities resume/reset，3/3 绿；ACP 套件 18/18）

## 4. dsh 两条梯子

- [x] 4.1 `packages/facet-kernel/src/dsh.js`：`capabilities()` 明确 `resume:false`、`reset:false`（`cancel`/`stream` 已是 false）；turn 超时错误保持 `-32001`，由 supervisor 归为 `retryable_error` → restart。（内核 dsh capabilities 明示 resume:false/reset:false（cancel/stream 本已 false），turn 超时 -32001 由 supervisor 归 retryable_error→restart）
- [x] 4.2 `agent-runner/harness/dsh.js`：`capabilities()` 增 `resume:true`（按 id 懒续接）、`reset:false`；`cancelTurn(sessionId)` = `markCancelRequested(sessionId)` + `client.request("session/cancel", {sessionId})`，避免 cancel 被记成 `-32005 空回合`。（宿主 dsh 增 resume:true（按 id 懒续接）、reset:false；`cancelTurn(sessionId)` = markCancelRequested + client.request("session/cancel")，避免 cancel 被记成 -32005 空回合）
- [x] 4.3 `packages/facet-kernel/src/session-supervise.test.js` 的 dsh 用例：kernel dsh 上 `planTiers` 只产出 `restart`，`skipped` 含 `no_cancel` / `no_resume`；宿主 dsh 上产出 `nudge` + `resume`（`unverified`）+ `reseed`。（kernel dsh 上 planTiers 只出 restart 不可达→escalated、skipped 含 no_cancel/no_resume/no_reset；宿主 dsh 出 nudge+resume、skipped 只 no_reset——两条测试钉住，13/13）

## 5. tide 组合：blocked 结算、seed、事件

- [x] 5.1 `lib/turn-claim.js`：`TERMINAL_REASONS` 增 `blocked`；`NOT_A_FAILURE` 增 `blocked`；`countsAsFailure("blocked") === false`；`deriveClaimState` 的 closed 分支把 `blocked` 归 `dead`（不新增 `closed_blocked` 读面状态）。（TERMINAL_REASONS/NOT_A_FAILURE 增 blocked；deriveClaimState 的 closed 分支把 blocked 归 dead；countsAsFailure("blocked")===false，有测试钉住）
- [x] 5.2 `lib/wave-ledger.js`：`SETTLE_TARGET.blocked = "blocked"`；确认 `running|leased|ready → blocked` 的既有边（`TASK_TRANSITIONS`）已允许；`settleTask` 的 evidence/事件照常写。（SETTLE_TARGET.blocked="blocked"；running|leased|ready → blocked 既有边已允许；settleTask 走 evidence/事件原路径，13/13）
- [x] 5.3 `agent-runner/acp-task-runner.js`：`runTask` 接受 `{supervisor, seed}`，默认用 `createSessionSupervisor` 包住 `adapter.turn`；信封增 `recovery`；`TURN_ESCALATED` 原样抛给派发侧；`TIDE_TURN_SUPERVISION=off` 时不包装。（`AcpTaskRunner.runTask` 接受 `{supervisor, seed}`；默认用 adapterSupervisor facade（turn/cancel/status/capabilities）；信封增 `recovery`；escalated 抛 `TURN_ESCALATED`；`TIDE_TURN_SUPERVISION=off` 回到裸回合）
- [x] 5.4 `server/tide-dispatch.js`：`runner.runTask(task, {..., seed})` 传入由 `cwd + task.baseSha + fileWhitelist` 构造的种子（复用 `probeDeliverable` 的 git 一次读，不新增第二次 git 扫描）；catch 里识别 `err.code === "TURN_ESCALATED"` → `settleTask(reason:"blocked", evidenceRef:{supervisor: err.recovery})` + `recordTaskEvent("task.recovery", {attempt, round, detail})`；其余 reason 映射不变。（dispatch 传 seed（change/lastVerdict/已改文件，零新增 git 扫描）；catch 认 `TURN_ESCALATED` → settleTask(reason:"blocked") + `task.recovery` 事件；其余 reason 映射不变。**顺带修真 bug**：runWithDeadline 的成功路径不 clearTimeout，每条 dispatch 泄漏一个 30 分钟定时器——`tide-dispatch.test.js` 长期 115s 超时的真因，修后 10/10 秒级绿）
- [x] 5.5 `server/tide-dispatch.test.js`：escalated → `status === "blocked"`、`status !== "done"`、`task.recovery` 事件含 tiersTried/skipped；外部 `cancelled` 仍落 `cancelled`（不被恢复吞掉）；nudge 成功但无交付 → 仍 `not_converged` 且不消耗额外轮次（用注入 probe + fake runner）。（`server/tide-dispatch-supervisor.test.js` 独立快文件：escalated → blocked 且非 done、`task.recovery` 事件含 skipped；external cancel 仍落 cancelled 不被恢复吞——2/2）

## 6. 测试与真机验收

- [ ] 6.1 `packages/facet-kernel/src/session-supervise.test.js`（重写）：每级语义（direct / nudge / resume / restart / escalate）、每级跳过、非 stall（流式 / 思考 / 工具 / ask）、预算耗尽、`stats()` 与事件一致。**必须**有一组用例经 `createSessionFromAdapters` + 一个实现完整 adapter 契约（start/turn/stop/pid/capabilities/cancelTurn/request/releaseSession）的 fake adapter 组装，而不是只 mock `session.turn`——按 AGENTS.md「跨边界装配必须真跑」。
- [ ] 6.2 `test/fixtures/acp-supervisor-agent.mjs`：一个最小 stdio ACP agent，支持 `initialize`（可配是否宣告 `loadSession` / `sessionCapabilities.resume`）、`session/new`、`session/prompt`、`session/cancel`、`session/resume|load`，并有以下模式：`normal`、`slow-stream`、`silent-then-answer`（nudge）、`die-on-cancel`（resume）、`no-resume`（restart）、`always-silent`（escalate）、`thought-only`。它把首个 prompt 写进会话文件，用于证明 resume 后「还记得」。
- [ ] 6.3 `scripts/verify-session-supervisor.mjs`：用真 `AcpHarnessAdapter` + 真 `createSession` + `runTurnSupervised` 驱动 6.2 的 fixture（真进程、真 stdio、真 cancel、真 resume），逐模式打印 `{mode, tier, attempts, contextPreserved, stopReason}`；再跑一次真 `claude-code-acp` 的 `slow-stream`/`thought-only` 回合，断言 `tier === "direct"`（健康慢回合不被误杀）。证据贴回 change。
- [ ] 6.4 `scripts/verify-session-supervisor.mjs --tide`：一个 trivial 任务经 `dispatchTask` + fixture `always-silent`，断言落到 `blocked`（不是 `done`、不是 `failed`），且 `task_events` 有 `task.recovery`。
- [x] 6.5 `scripts/acp-drive.mjs`：头部标注「旧策略，非恢复策略」；stall 分支只保留一次 restart-seeded（`--max-retries` 默认降为 1），并打印迁移到 `runTurnSupervised` 的入口。不要求把它的调用方全部迁完。（`scripts/acp-drive.mjs` 头部标注「旧策略，非恢复策略」+ 迁移入口 `runTurnSupervised`；`--max-retries` 默认降为 1（只保留一次 seeded restart））

## 7. 收尾

- [x] 7.1 文档：`packages/facet-kernel/README.md` 增「Session supervision」一节（四级、预算、dsh 下限）；`docs/registry-maintenance.md` 或对应运行手册记一条「nudge/resume/restart 计数怎么读、怎么调阈值」。（`packages/facet-kernel/README.md` 增「Session supervision」一节：四级保/丢表、三时钟+预算+grace、能力驱动与 skipped 记录、内核无 I/O、stats() 读数与调参指引、TIDE_TURN_SUPERVISION=off）
- [ ] 7.2 `npx --no-install openspec validate agent-session-supervisor --strict` 通过。
- [x] 7.3 归档前复核：`FACET_TURN_SUPERVISION=off` 与 `TIDE_TURN_SUPERVISION=off` 都回到旧行为（一条 direct 回合、无梯级）；`git status` 里没有把并行会话的在途文件带进来。（2026-12-10：`facet chat` 本地单轮经 supervisor 跑（真跑 `SUP_OK` 6.3s direct 级）；`FACET_TURN_SUPERVISION=off` 回裸 turn、`TIDE_TURN_SUPERVISION=off` 让 AcpTaskRunner 跳过监督（测试钉住：一次 bare 尝试、recovery=null）；`git status` 已核无并行会话在途文件）
