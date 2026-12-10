# Proposal

## Why

2026-12-09 现场：一个 ACP/dsh 回合挂住——进程停在 ~0% CPU、零 stream delta、`turn()` 永不 settle。这不是某一个 harness 的缺陷：doubao、gemini、antigravity、claude 都会出现（网络半死、上游不关流、agent 进入不产出的循环、工具卡在一个永不返回的系统调用）。**「挂住」是长回合的常态，不是异常**。

操作者今天的处置是「第一次卡住就 kill」。这是错的：kill 同时丢掉两样最贵的东西——

- **会话上下文**：agent 侧的 transcript、已完成的工具调用及其因果链；
- **部分产出**：已经改过的文件、已经跑过的工具。

重试因此从零开始。`scripts/acp-drive.mjs` 正是这个模式的化石：stall → `SIGKILL` → 用 corrective taskfile 重开（`scripts/acp-drive.mjs:89-97`、`111-137`）。它救了无人值守，但每次恢复都以「忘掉一切」为代价。

成熟实践给出的答案不是「更快的 kill」，而是**分级恢复、先保上下文**：

- Temporal 的 Activity Heartbeat + Heartbeat Timeout + RetryPolicy：心跳是进度，心跳超时才判死；心跳可携带 progress payload，下一次尝试可以「接着」而不是从零（docs.temporal.io/activities）。
- LangGraph 的 checkpointer + `Command(resume)`：故障后从最后一个成功的 super-step 重启，已完成节点的 pending writes 保留，不重跑（langchain-ai.github.io/langgraph/concepts/persistence、/human_in_the_loop）。
- ACP 的 `session/resume`：重连既有会话而不重放历史，进程换了、对话还在（agentclientprotocol.com/protocol/session-setup）。
- AWS ASL 的 `HeartbeatSeconds` + `Retry`、Azure Durable Functions 的 retry policy + 「durable timer 与 activity 赛跑」：心跳/墙钟两种超时分开，重试有退避与上限（states-language.net/spec.html、learn.microsoft.com/azure/azure-functions/durable/durable-functions-error-handling）。

facet-kernel 已经具备做这件事的全部缝：`session.turn` 是唯一的回合入口（`packages/facet-kernel/src/session.js:145-152`）；ACP 适配器持久化 agent 侧 sessionId，并在下一次 `#ensureSession` 时发 `session/resume`（`agent-runner/harness/acp.js:447-523`）；`releaseSession` 能主动忘掉它（`acp.js:657-665`）；`turn-contract` 已把「settled + stopReason + activeTurns 归零」写成可执行契约（`packages/facet-kernel/src/turn-contract.js:45-72`）。恢复策略应当长在这里，而不是长在某个宿主脚本里。

已有原型 `packages/facet-kernel/src/session-supervise.js` + 7 条测试是第一刀，方向对，但有四个按成熟实践看必须修的硬伤（design D2 逐条给出证据）：

1. **nudge 在同一 session 上并发发第二条 prompt**（`session-supervise.js:152-167`）。ACP 的回合生命周期是「一条 `session/prompt` 完成后再发下一条」，而本适配器的收集器按 `acpSessionId` 单槽存放（`acp.js:573-601`）：第二条 prompt 会覆盖第一条的收集器，第一条的 `finally` 又会删掉第二条的——不是恢复，是串台。正确做法是先 `session/cancel`，等原回合 settle 成 `cancelled` 并收下 partial，再发 nudge。
2. **host-agnostic 内核里 `execFileSync("git", ...)`**（`session-supervise.js:50-61`）。恢复种子（工作区改了什么）只有宿主看得见，必须由宿主注入，内核不得依赖 git。
3. **不检查适配器是否支持该级**（`session-supervise.js:138-141`）。在 kernel 的 dsh 适配器（`stream:false`、`cancel:false`、无 session store，`packages/facet-kernel/src/dsh.js:103-105`）上，它会「假装」走过 nudge/resume，实际上什么也没保。
4. **用文本判成功**（`session-supervise.js:164`，`/卡在|stuck|blocked/`，且两支返回相同）。文本不是证据；证据是 `stopReason`，以及其后的 convergence/gate。

所以：把「分级恢复」做成 facet 的一等能力——**每回合、会话层、四级、可观测、可回滚**——而不是每个宿主各自维护一份 kill 脚本。

## What Changes

- **新增会话层 supervisor**（替换现有原型）：`packages/facet-kernel/src/session-supervise.js` 导出 `runTurnSupervised(session, text, opts)` 与 `createSessionSupervisor(session, defaults)`。回合按 `direct → nudge → resume → restart → escalated` 走；每级有前置条件、独立预算、成功判据；任一级 settle 即停；全耗尽诚实抛 `TURN_ESCALATED`。
- **会话层补齐控制动词**（`packages/facet-kernel/src/session.js`）：新增 `cancel(sessionId)`、`reset(sessionId)`、`capabilities()`；`turn` / `stop` / `info` 契约不变。`cancel` 优先走适配器新增的 `cancelTurn`，否则在 `capabilities.cancel === true` 时走 `request("session/cancel")`；`reset` 走 `releaseSession`（忘掉持久化 id），没有就如实报不支持。
- **适配器能力表附加两键**（`packages/facet-kernel/src/harness.js`）：`resume`（能否重挂既有 agent 会话）、`reset`（能否主动忘掉会话）。缺省即 false；现有适配器不报 = 不启用对应级，不假装。
- **ACP 适配器补三处**（`agent-runner/harness/acp.js`）：
  - `agent_thought_chunk` 作为**存活脉冲**转发（不带文本）——今天它被丢进 else 分支，长思考期在 supervisor 眼里就是「死」；`known updates` 明明已列出它（`acp.js:66-78`）。
  - `cancelTurn(sessionId)` + `releaseSession` 既有语义组成 cancel/reset 控制面。
  - resume **按 wire 真正宣告的能力门控**：`sessionCapabilities.resume` 才发 `session/resume`；只有 `loadSession` 时发 `session/load`（会重放历史）；两者都无则新建。今天的代码用 `loadSession !== false` 去发 `session/resume`（`acp.js:236`、`481-493`），在不宣告 resume 的 agent 上会失败并**静默 fallback 到新会话**——supervisor 必须能读到 `resumed: resume|load|new`，否则无法诚实记账。
- **tide 组合**（`server/tide-dispatch.js`、`agent-runner/acp-task-runner.js`）：runner 用 supervisor 包住每轮的 `adapter.turn`，信封带 `recovery`；`TURN_ESCALATED` → `settleTask(reason:"blocked")`（**复用既有 `blocked` 状态，不新增状态**）；每级切换/跳过写 `task.recovery` 事件。收敛（`server/tide-convergence.js`）与闸门（`server/tide-gate.js`）判据不变：supervisor 只回答「回合有没有 settle」，不回答「有没有交付」「质量好不好」。
- **终止词表扩展**（`lib/turn-claim.js`、`lib/wave-ledger.js`）：`blocked` 并入 `TERMINAL_REASONS`，`SETTLE_TARGET.blocked = "blocked"`，并进 `NOT_A_FAILURE`（不是代码失败，不进失败分母）；`blocked → ready` 的既有边让它可再跑。
- **旧驱动降级**（`scripts/acp-drive.mjs`）：头部标注为旧策略；stall 后不再「kill + corrective 重开」两次以上，只保留一次 restart-seeded，并指向 supervisor 的迁移入口。它不是本 change 的实现对象，只是不再冒充恢复策略。

## Capabilities

### New Capabilities

- **`agent-session-recovery`**：会话层分级恢复契约——存活脉冲判 stall、四级阶梯的精确语义与前置条件、逐级预算、诚实 escalate、每级/每次跳过可观测、与 tide 的回合/attempt/闸门组合、以及不并发不重复执行的幂等约束。

### Modified Capabilities

- **`harness-adapter`**（ADDED，不改既有条目）：回合必须能暴露**存活脉冲**（文本增量、思考心跳、工具生命周期）与**协作式取消/重置**控制面；ACP 的 resume 必须按 wire 宣告的 `sessionCapabilities.resume` / `loadSession` 分别使用 `session/resume` / `session/load`，不得用其一冒充另一；重挂结果必须可读（`resumed`）。

## Impact

- **代码**：
  - `packages/facet-kernel/src/session-supervise.js`（重写原型：脉冲时钟、工具时钟、硬上限、四级、事件、计数器）
  - `packages/facet-kernel/src/session.js`（`cancel` / `reset` / `capabilities`）
  - `packages/facet-kernel/src/harness.js`（能力表 + `resume` / `reset`）
  - `packages/facet-kernel/src/index.js`、`index.d.ts`、`package.json`（导出 `./session-supervise`）
  - `agent-runner/harness/acp.js`（思考脉冲、`cancelTurn`、`resumed`、resume 能力门控）
  - `agent-runner/acp-task-runner.js`（supervisor 包装 + `recovery` 信封 + `seed` 注入）
  - `server/tide-dispatch.js`（`blocked` 结算 + `task.recovery` 事件 + seed 供给）
  - `lib/turn-claim.js`、`lib/wave-ledger.js`（`blocked` 终止词）
  - `scripts/acp-drive.mjs`（旧策略标注/收敛为一次 restart-seeded）
- **测试**：
  - `packages/facet-kernel/src/session-supervise.test.js`（重写：每级语义、跳过、预算、非 stall、dsh 降级；用**真 adapter 契约**经 `createSessionFromAdapters` 组装，不只 mock `session.turn`）
  - `agent-runner/harness/acp-thought-pulse.test.mjs`（思考脉冲/取消/resume 记账）
  - `server/tide-dispatch.test.js`（escalated → blocked、外部 cancel 不被吞、recovery 事件）
  - `lib/turn-claim.test.mjs` 或既有 `scripts/test-turn-claim.mjs`（词表/失败分母）
  - `test/fixtures/acp-supervisor-agent.mjs` + `scripts/verify-session-supervisor.mjs`（真进程、真 stdio、真 cancel/resume 的真机验收）
- **兼容 / 回滚**：
  - `FACET_TURN_SUPERVISION=off`：supervisor 退化为单次 direct + 硬上限（不 kill、不梯级），行为回到今天。
  - `TIDE_TURN_SUPERVISION=off`：派发侧不启用（runner 直接调 `adapter.turn`）。
  - 预算全走 env（`FACET_TURN_STALL_MS` / `FACET_TURN_TOOL_STALL_MS` / `FACET_TURN_ATTEMPT_MS` / `FACET_TURN_BUDGET_MS`），默认保守。
  - 外部取消（操作者 stop、budget 路径）是**终态**：supervisor 原样返回 `cancelled`，绝不把它当作「可恢复的 stall」。
- **非目标**：
  - 不做进程管理器（不管 spawn 策略、pod、RSS、跨任务熔断）。
  - 不做「全部重试」的锤子：非可重试错误立即 escalate；外部取消是终态。
  - 不判质量/不判交付（convergence + gate 的职责）。
  - 不做工具调用重复检测（OpenHands 那类按内容判 loop）；本 change 只看存活信号，重复检测是后续独立层。
  - 不改 ACP 协议，不改 `turn-contract` 的成功语义。
