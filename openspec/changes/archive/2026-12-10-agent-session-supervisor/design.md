# Design

## Context

「长回合挂住」是**会话层**事实：`session.turn()` 的 promise 永不 settle，进程还在、CPU 近零、没有 delta。今天这条链上没有任何一处拥有「等多久算挂、挂了以后怎么办」的策略：

- `packages/facet-kernel/src/session.js:145-152`：`turn` 只做 `ensureStarted → adapter.turn → 补 stopReason`，没有 watchdog。
- `agent-runner/harness/acp.js:605-614`：`session/prompt` 的 `#request` **不传 timeout**（`#request` 默认 `timeoutMs = 0`，`acp.js:393-416`），所以上游不关流就是无限等。
- `packages/facet-kernel/src/dsh.js:167-223`：kernel 的 dsh 适配器自带 120s 硬超时（`turnTimeoutMs`，`dsh.js:88`），但它**没有增量流**（`capabilities.stream === false`，`dsh.js:103-105`），挂住只能表现成超时错误，无法区分「在想」与「死了」。
- `agent-runner/harness/dsh.js:447-465`：宿主的 dsh 适配器有流、有取消、有「思考心跳」（`onDelta(null, true)`，`dsh.js:640-642`），注释里写得很清楚：*「座位在首字节前要花 3.5–13s 推理，dsh 把它发成 reasoning-delta，这条车道以前把它丢掉，于是调用方看到彻底沉默、判定为挂住」*。这条注释就是本设计的第一条判据来源。
- `server/tide-dispatch.js:326-333`：派发侧在整轮 runTask 期间持续 heartbeat，所以**恢复期间 claim 不会过期**——恢复不需要自己管租约。
- `server/tide-convergence.js:66-89`：收敛只看 `stopReason + 交付观察 + 任务声明`；`cancelled → inconclusive`，`end_turn + 无交付 → not_converged`。它回答的是「有没有交付」，不是「有没有 settle」。
- `lib/turn-claim.js:35-38`：终止词表封闭，`blocked` 不在其中；`settleTask` 只能落到 `TASK_TRANSITIONS` 允许的状态（`lib/wave-ledger.js:1145-1202`）。

结论：supervisor 必须长在 `session.turn` 外面（因为它需要 `session.stop()` 换进程、需要适配器控制面发 cancel），但**只回答一个问题**：这个回合有没有 settle。交付归 convergence，质量归 gate。

## D1 — Stall 判据：三个时钟 + 一个存活状态

### 时钟

| 时钟 | 信号 | 默认 | 触发结果 |
| --- | --- | --- | --- |
| **脉冲时钟（主）** | `lastPulseAt`：文本 delta、`onPulse(source)`（思考 / 工具 / 计划 / usage） | `stallMs = 300s` | `STALLED_NO_PULSE` |
| **工具时钟（次）** | 有未闭合的 tool call（已见 `tool_call`，未见 terminal `tool_result`）时，阈值换成 `toolStallMs` | `toolStallMs = 1200s` | `STALLED_TOOL` |
| **硬上限（三）** | 单次尝试墙钟，无论有没有脉冲 | `attemptTimeoutMs = 1800s` | `HARD_CAP` |
| **总预算** | 跨全部尝试 | `totalBudgetMs = 3600s` | `BUDGET_EXHAUSTED` → escalate |

为什么脉冲是主判据：流式输出本身就是「还在推进」的证据。Temporal 把这件事说成 heartbeat：「每次 ping 告诉 Cluster 这个 Activity 还在推进、Worker 没崩」，并把 **Heartbeat Timeout** 定义为两次心跳之间的最大间隔，超时才失败（[docs.temporal.io/activities](https://docs.temporal.io/activities#activity-heartbeat)）。AWS ASL 同理：`HeartbeatSeconds` 是两次心跳的间隔上限，且**必须小于** `TimeoutSeconds`；任一超时都判 `States.Timeout`（[states-language.net/spec.html](https://states-language.net/spec.html)）。所以「总时长」和「多久没动静」必须是两个时钟，不能一个墙钟打死所有慢回合。

为什么要有工具时钟：一个 `npm test` / 构建 / 安装可以十几分钟一声不吭，但它在工作。把「无 delta」直接等于「挂住」会误杀健康的长工具。Temporal 的建议是「按『你怎么知道自己在推进』来设计心跳，而不是按时间」；对工具来说，推进的证据是「有工具在跑」。OpenHands 的 stuck detector 也不是按沉默判，而是按**重复模式**（同一 action-observation 4 次、同一 action 报错 3 次、连续 3 条 agent 消息、交替 6 轮、重复 context window 错误）才判 loop（[docs.openhands.dev/sdk/guides/agent-stuck-detector](https://docs.openhands.dev/sdk/guides/agent-stuck-detector)）。本 change **不做**内容级重复检测（见 D9），但借此说明：沉默 ≠ 循环，检测要分层。

**通道**：supervisor **总是**自己挂 `onDelta` / `onPulse` / `onEvent` / `onAsk`，调用方传入的同名回调只是被转发。MUST NOT 由「调用方有没有传 `onDelta`」决定是否计时——原型 `session-supervise.js:97-99` 只在 `opts.onDelta` 存在时才挂计时器，等于没有消费者就没有 stall 检测。

为什么还要硬上限：一个「持续吐字但永远不结束」的回合能骗过脉冲时钟。Azure Durable Functions 的处理是「造一个 durable timer 与 activity 任务赛跑」，到点就不再等（[learn.microsoft.com/.../durable-functions-error-handling](https://learn.microsoft.com/en-us/azure/azure-functions/durable/durable-functions-error-handling)）。ASL 的 `TimeoutSeconds` 也是这个角色。硬上限是**兜底**，不是首选触发器——它的默认 30 分钟远大于 5 分钟的脉冲阈值，所以真正的挂住会在 5 分钟内被发现。

### 存活状态（决定从哪一级开始）

`session.status()` 返回 `{ started, pid, activeTurns, ready }`。回合未 settle 时：

- `activeTurns > 0` 且 `pid` 在 → **进程还活着、回合还在飞**：可以 nudge（先 cancel 再续问）。
- `activeTurns === 0` 或 `pid === null` → **runtime 已死**：没有可 cancel 的对象，直接进 resume。
- `ready === false` 且 `pid === null` → cold：下一次 `turn` 会重新 `start`，等价 resume/restart。

这不是重复的判据，而是**分级选择器**：Temporal 的 Start-To-Close Timeout 专门用来发现「Worker 崩了但 Server 不知道」，因为「Server 不会在 Worker 失联或崩溃时检测失败」；而 heartbeat 用来发现「还活着但不推进」。两件事，两条证据（[docs.temporal.io/activities](https://docs.temporal.io/activities)）。

### 什么不是 stall

1. **慢但流式**：任何脉冲都重置时钟。典型：模型思考 90s 后开始吐字——dsh 的 `onDelta(null, true)` 与 ACP 的 `agent_thought_chunk` 都算脉冲。
2. **工具在跑**：用工具时钟（20 分钟）而不是脉冲时钟（5 分钟）。
3. **在等人回答**：`onAsk({deadlineAt})` 打开的窗口内，回合是「被外部输入阻塞」，不是「挂住」。nudge 会 cancel 掉这个问题（ACP 规范要求客户端对未决 `session/request_permission` 回 `cancelled`，`session/cancel` 后 agent 必须以 `cancelled` 结束原 prompt——[agentclientprotocol.com/protocol/prompt-turn](https://agentclientprotocol.com/protocol/prompt-turn#cancellation)），把「等人」变成「问题丢了」。所以 ask 窗口内脉冲时钟暂停，窗口结束（adapter 自己会 cancel 未答的 ask，`agent-runner/harness/dsh.js:456-462`）再恢复计时。
4. **外部取消**：操作者 stop / budget 路径发出的 cancel 是终态。supervisor 只对自己发出的 cancel 负责（`cancelByUs` 标记），否则原样返回 `cancelled`。这一条防的是「恢复逻辑把人的停止当成故障又跑一遍」。
5. **非可重试错误**：见 D3 的 `nonRetryable`。认证失败、provider 不全、cwd 不匹配、能力不支持——重试四次只是烧钱。Temporal 的 RetryPolicy 有 `Non-Retryable Errors`，Azure 的自定义 retry handler 也对 validation error 直接放弃（[docs.temporal.io/encyclopedia/retry-policies](https://docs.temporal.io/encyclopedia/retry-policies)、[Azure 同上](https://learn.microsoft.com/en-us/azure/azure-functions/durable/durable-functions-error-handling)）。

## D2 — 对原型的批判（为什么重写而不是复用）

原型的方向（分级、delta 重置时钟）是对的，7 条测试也钉住了主干。但按上面的判据，它有 5 个必须修的硬伤：

1. **nudge 并发第二条 prompt（最严重）**
   `session-supervise.js:152-167` 直接 `attemptOnce(nudgePrompt, "nudge")`，没有 cancel。ACP 的回合生命周期是「一条 `session/prompt` 完成后再发下一条」，而本适配器的收集器按 `acpSessionId` **单槽**存放：`this.#turnCollectors.set(rec.acpSessionId, ...)`（`acp.js:573`），`finally` 里 `delete`（`acp.js:615-617`）。第二条 prompt 会覆盖第一条的收集器；第一条结束时又会把第二条的收集器删掉。结果不是「保住上下文」，而是两条回合互相踩。正确顺序必须是 **cancel → 等原回合 settle 成 `cancelled`（收下 partial）→ 断言 `activeTurns === 0` → 再发一条 nudge**。
2. **内核 shell out 到 git**
   `session-supervise.js:50-61` 用 `execFileSync("git", ["status", "--short"])`。facet-kernel 是 host-agnostic 的执行内核（`packages/facet-kernel/package.json` 的 description、`session.js:1-13`），不得假设 git、不得同步阻塞事件循环。种子必须由宿主注入（tide 已经有 `probeDeliverable` 那一次 git 读，`server/tide-convergence.js:120-200`）。
3. **梯级不看适配器能力**
   `session-supervise.js:138-141` 只按 `maxNudge/maxResume/maxRestart` 生成计划。在 kernel dsh（`stream:false`、`cancel:false`、无 session store，`packages/facet-kernel/src/dsh.js:103-105`）上，它会执行 nudge/resume，实际什么也没保，却记为「恢复成功」。这是**假装**，比不恢复更糟。计划必须由 `session.capabilities().control` 生成，并在每次跳过时记录原因。
4. **用文本判成功**
   `session-supervise.js:164-167`：`if (r.text && r.stopReason && !/卡在|stuck|blocked/i.test(r.text.slice(0,200)))` 与下一行返回**完全相同**——正则分支是死代码；而「文本里没说卡住」从来不是成功证据。成功判据只有 `stopReason`（且不是 cancelled），其余交给 convergence/gate。
5. **没有总预算，也没有逐级事件**
   每级 1 次、每次 30 分钟，最坏 2 小时且没有全局闸；`onRecover` 只在失败后猜「下一级」，最后一级失败时提前报 `escalated`（`session-supervise.js:190`），所以「nudge 成功率多少」根本不可测。另有死代码：`const hardCap = setTimeout(() => {}, …); clearTimeout(hardCap);`（`:91-92`）。

原型保留的价值：`RECOVERY_TIERS` 的名字与顺序、delta 重置时钟的测试、escalate 不伪造成功的姿态。实现时重写文件、保留这些不变量。

## D3 — 梯级：精确语义、预算、保什么/丢什么

梯级顺序固定：**direct → nudge → resume → restart → escalated**。顺序的唯一原则是「先保最多上下文」：

| 级 | 保留 | 丢失 | 依据 |
| --- | --- | --- | --- |
| direct | 全部 | — | — |
| nudge | 会话 transcript + 进程内存 + 已完成的工具结果 | 被打断的那次模型调用 | Temporal heartbeat：活着就续，不重启 |
| resume | agent 侧会话 transcript + 工作区 | 进程内存（socket、子进程、内存态） | ACP `session/resume` 不重放历史，只恢复上下文 |
| restart | 只有工作区 + 证据种子 | 会话与进程内存 | LangGraph「从最后一个成功 super-step 重启」的降级版：没有 checkpoint，就用工作区当 checkpoint |
| escalated | 无（诚实失败） | — | 绝不伪造 `end_turn` |

### Tier 0 — direct

一次 `session.turn(text, {onDelta, onPulse, onEvent, onAsk})`，同时跑三个时钟。成功 = resolve。`stopReason` 原样记录。

**外部取消**：resolve 且 `cancelled === true` 且 `cancelByUs === false` → 直接返回 `{tier:"direct", cancelled:true}`，不进入梯级。tide 的 `dispatchTask` 已有 `result.cancelled` 分支（`server/tide-dispatch.js:344-352`），语义不变。

**可重试错误**：抛出但属于可重试族（`-32005` 空回合、`-32003` LLM 失败、`-32001` 超时、`ACP agent exited`、`ECONNRESET/EPIPE`）→ 进入 Tier 1。非可重试族（`-32004` 冷启动、`NO_PROVIDER` / `INCOMPLETE_PROVIDER` / `UNKNOWN_PROVIDER_API`、`SESSION_CWD_MISMATCH`、`-32006` 能力不支持、权限拒绝）→ **直接 escalate**，reason `non_retryable:<code>`。这是 Temporal/Azure 的 non-retryable 纪律。

### Tier 1 — nudge（同会话、全内存）

**前置条件**（全部满足才尝试，否则 `skip:no_cancel` / `skip:runtime_gone`）：
- `capabilities.control.cancel === true`；
- 回合仍未 settle；
- `status().activeTurns > 0`（有东西可 cancel）。

**动作**（严格顺序）：

1. `session.cancel(sessionId)`，置 `cancelByUs = true`（只在发出 cancel 时回合仍未 settle 才置位；已 settle 的竞态按上一条处理）。
2. 用 `cancelGraceMs = 30s` 等原回合 settle。
   - settle 且 `stopReason !== "cancelled"` → 它其实自己完成了：按 direct 返回（race 输了，没有发生 nudge）。
   - settle 且 `cancelled` → 收下 `text` 作为 **partial**（ACP 的 `turn` 在 cancelled 分支返回累计 `text_acc`，`acp.js:622-625`）。
   - 不 settle → 进程真卡死（cancel 都没被处理）：`session.reset()` + `session.stop()` 杀进程，**跳过 nudge 直接进 resume**，记 `nudge_unresponsive`。
3. 断言 `status().activeTurns === 0`。不为 0（适配器泄漏）→ 同样杀掉进 resume。
4. 在**同一个 sessionId** 上再发一条 nudge turn：

```
[supervisor] 上一个回合被中断（连续 {{idleSec}}s 无任何输出）。不要从头重做。
已可见的最后输出：
{{partial ≤ 2000 字}}
原任务摘要：{{digest ≤ 800 字}}
先用一句话说明你做到哪、卡在哪；然后从断点继续完成原任务。
若卡点必须等外部输入，直接说明并停下，不要空转。
```

5. 成功 = settle 且 `stopReason !== "cancelled"`。空文本由适配器抛 `-32005`，所以「settle 且有文本」是适配器契约的下限，supervisor 不额外读文本。

**预算**：`maxNudge = 1`。第二次 nudge 通常是在为一个已经进入循环的 agent 续命；OpenHands 的 loop 阈值是 3–4 次重复，一次 nudge 已经给了它「报状态并继续」的机会。可配，但默认 1。

### Tier 2 — resume（同 sessionId、新进程）

**前置条件**：`capabilities.control.resume === true`。持久化 id 是否真的可用由适配器判定；supervisor 只看能力位，并把结果里的 `resumed:"new"` 当作「没保住」记账。否则 `skip:no_resume`。

**动作**：

1. `session.stop()`——必须换进程；resume 的意义就是「进程没了、对话还在」。
2. 同一 sessionId 发 resume turn。适配器的 `#ensureSession` 会 `session/resume`（或 `session/load`）；这不是 supervisor 的职责（`acp.js:465-523`）。
3. 读结果里的 `resumed: "resume" | "load" | "new"`：
   - `resume` / `load` → `contextPreserved:"verified"`；
   - `new` → `contextPreserved:"lost"`，但仍算 resume 级完成（prompt 带种子，不会从零）；
   - 无该字段 → `"unverified"`。

**resume 的诚实性**：ACP 规范把两件事分开——`loadSession` 门控 `session/load`（**会重放全部历史**），`sessionCapabilities.resume` 门控 `session/resume`（**不重放**）。今天的 ACP 适配器用 `agentCapabilities.loadSession !== false` 去决定发不发 `session/resume`（`acp.js:236`、`481-493`），在只宣告 `loadSession` 的 agent 上会 resume 失败并**静默 fallback 新会话**（`acp.js:491-493`）。supervisor 不能把这种「静默新建」记成「会话保住了」。所以要求适配器回报 `resumed`，并把 `new` 记为 `lost`。规范依据：[agentclientprotocol.com/protocol/session-setup](https://agentclientprotocol.com/protocol/session-setup)。

**提示词**始终带种子（下面的 `renderSeed`），所以即使 resume 静默失败，回合也不是「裸重试」。

**预算**：`maxResume = 1`。

### Tier 3 — restart（新会话、证据种子）

**前置条件**：无（永远可尝试）。但「新会话」怎么得到分三种，必须如实标注：

| 适配器能力 | 动作 | `contextPreserved` |
| --- | --- | --- |
| `reset === true` | `session.reset(sessionId)`（忘掉持久化 id）→ `stop()` → turn | `"none"` |
| `resume === false` | `stop()` → turn（没有 resume 能力，重启不可能悄悄重挂） | `"none"` |
| `resume === true && reset === false` | `stop()` → turn，可能是重挂 | `"unverified"`（`mode:"reseed"`） |

**动作**：

1. 按上表 reset/stop。
2. 组装种子（`seed` 由宿主注入，见 D5；内核默认 `null`，提示词退化为「自己先核对工作区」）：

```
上次运行在 {{lastTier}} 之后仍未能 settle，已换新会话。你没有上一段对话的记忆，只有这份证据：
工作区改动（git status --short，最多 30 行）：
{{seed.workspace}}
改动文件：{{seed.files ≤ 20}}
最后输出：{{partial ≤ 2000 字}}
原任务摘要：{{digest ≤ 800 字}}
先读证据核对现状；只做尚未完成的部分；不要重做已完成的工作；
有副作用的动作（发送 / 提交 / 删除 / 发布）先确认是否已经发生。
```

3. 成功 = settle 且非 cancelled。

**预算**：`maxRestart = 1`。为什么只有一次：restart 是唯一「可能重复执行副作用」的一级；LangGraph 的经验是 resume 会把节点从头再跑一遍（interrupt 之前的代码会重跑），所以「重开」天然带重复副作用风险（[langchain-ai.github.io/langgraph/concepts/human_in_the_loop](https://langchain-ai.github.io/langgraph/concepts/human_in_the_loop)）。一次 + 明确的「先核对再动手」提示，是把风险钉在可审计范围内。

### Tier 4 — escalated

抛 `TURN_ESCALATED`，`err.recovery = {tier:"escalated", tiersTried, skipped, attempts, totalMs, lastStopReason, lastError}`。

- 不返回假 `text`、不伪造 `stopReason`、不把最后一次 cancelled 当成功。
- 这是给宿主的**信号**，不是给用户的文案：tide 把它落成 `blocked`（D5），读面显示「运行时未能收敛，需人工/环境介入」。

### 预算汇总

| 参数 | 默认 | env |
| --- | --- | --- |
| `stallMs`（无脉冲） | 300s | `FACET_TURN_STALL_MS` |
| `toolStallMs`（工具在跑） | 1200s | `FACET_TURN_TOOL_STALL_MS` |
| `attemptTimeoutMs`（单次硬顶） | 1800s | `FACET_TURN_ATTEMPT_MS` |
| `cancelGraceMs` | 30s | `FACET_TURN_CANCEL_GRACE_MS` |
| `totalBudgetMs` | 3600s | `FACET_TURN_BUDGET_MS` |
| `maxNudge` / `maxResume` / `maxRestart` | 1 / 1 / 1 | `FACET_TURN_MAX_*` |

每次尝试的上限 = `min(attemptTimeoutMs, remainingTotal)`；剩余 ≤ 0 → `budget_exhausted` 直接 escalate。默认值的依据：dsh 的座位首字节前要 3.5–13s 推理（`agent-runner/harness/dsh.js:447-448`），健康回合可以想几分钟；一个安装/构建/测试工具可以沉默十几分钟。5 分钟「零脉冲」已经不是思考，20 分钟「工具未闭合」才是异常。

## D4 — dsh：两种适配器，两条诚实的梯子

**kernel dsh（`packages/facet-kernel/src/dsh.js`）**：`stream:false`、`cancel:false`、无 session store、每回合 120s 硬超时。
→ 没有脉冲通道，nudge 不可能（cancel 发不出去，且第二条 prompt 会与在飞的 prompt 打架）；没有持久化 id，resume 不可能。
→ 梯子实际是：**direct →（超时错误 -32001）→ restart（stop 后新 start；因为没有 resume 能力，新 start 必然是全新会话）→ escalate**。`nudge` / `resume` 以 `skip:no_cancel` / `skip:no_resume` 记录，并在结果事件里标 `detection:"hard_cap_only"`，不假装。
→ 这也意味着 kernel dsh 的「检测」只能靠硬超时，而不是脉冲。设计必须承认：**dsh 的梯子底在 restart-seeded**。

**宿主 dsh（`agent-runner/harness/dsh.js`）**：`stream:true`（含思考心跳）、`cancel:true`（`markCancelRequested` + `client.request("session/cancel")`，`dsh.js:159-165`、`540`）、会话按 id 懒创建或续接（`dsh.js:447-451`），但**没有 `releaseSession`**。
→ nudge 可用（前提是 `session.cancel()` 走 `cancelTurn`，让 adapter 先 `markCancelRequested` 再转发；否则 cancel 会以 `-32005 空回合` 结算，标签错但仍是 settle）。
→ resume 标记 `unverified`（服务端按 id 续接，但没有持久化 id 的硬证据）。
→ restart 只能 `reseed`（`resume === true && reset === false`），如实标 `"unverified"`。
→ 若要启用「verified resume」，需要宿主 dsh 补一个 `persistedSessionId(sessionId)` 或 `releaseSession`；本 change 只加 `resume:true`，不加 `reset`（tasks 4.2）。

## D5 — 与 tide 的组合：三个问题、三层回答

```
claim (lib/turn-claim, attempt)  ── 谁在跑、还活着吗
  └─ dispatchTask（server/tide-dispatch）  ── attempt 的结算
       ├─ round（convergence 的轮次）      ── 有没有交付
       │    └─ turn（supervisor）           ── 有没有 settle
       └─ gate（server/tide-gate）          ── 质量好不好
```

**关键点 1：supervisor 在一轮之内，不消耗收敛轮次。**
`dispatchTask` 的 `for round` 循环（`tide-dispatch.js:336-392`）把每次 `runner.runTask` 当一轮；`AcpTaskRunner.runTask` 在 `finally` 里 `releaseSession`（`acp-task-runner.js:92-101`）。supervisor 包在 `runTask` 内部，nudge/resume/restart 都发生在**同一轮、同一 attempt** 内：不重新 claim、不涨 attempt、不消耗 `TIDE_CONVERGENCE_ROUNDS`。恢复成功后，这一轮的 `stopReason` 照常交给 `classifyConvergence`；恢复耗尽才把整轮判成失败信号。

**关键点 2：lease 不会因为恢复而丢。**
`dispatchTask` 在进入 round 循环前就起了 `setInterval(heartbeatTask)`（`tide-dispatch.js:326-333`），恢复期间它照常续租（`lib/turn-claim.js:61-65`：`HEARTBEAT_MS=30s`、`LEASE_MS=90s`）。所以 supervisor **不需要**自己管租约、更不该自己写 ledger。这也解释了为什么 claim 级的 `stalled` 读面状态（`turn-claim.js:44-56`）不是触发器：它观测的是 attempt 心跳，而恢复期间心跳是正常的。

**关键点 3：escalate → `blocked`，不是 `done`、不是 `failed`。**
`dispatchTask` 今天的 catch 把任何错误按 `reasonOf` 落成 `failed` / `interrupted` / `cancelled`（`tide-dispatch.js:99-105`、`508-516`）。`failed` 会进失败分母，而且把「运行时没法收敛」误记成「代码失败」。本 change：

- 新增终止理由 `blocked`：`TERMINAL_REASONS` 加一项、`SETTLE_TARGET.blocked = "blocked"`、`NOT_A_FAILURE` 加一项、`countsAsFailure("blocked") === false`、`deriveClaimState` 的 closed 分支把 `blocked` 归到 `dead`（closed without ok）。
- `TURN_ESCALATED` 在 `dispatchTask` 里被识别（`err.recovery.tier === "escalated"` 或 `err.code === "TURN_ESCALATED"`）→ `settleTask(reason:"blocked", evidenceRef:{ supervisor: err.recovery })` + `recordTaskEvent("task.recovery", …)`。
- `blocked → ready` 是既有合法边（`lib/wave-ledger.js:616`），所以人工/环境修好后可再派；它不是终局。
- 不新增任务状态：`blocked` 本来就在状态机里（gate fail 也落这里）。这与 `tide-turn-convergence` 的「不新增任务状态」不冲突。

**关键点 4：外部取消不被吞。**
tide 的 cancelled 分支（`tide-dispatch.js:344-352`）优先于一切：supervisor 见到 `cancelled` 且 `cancelByUs === false` 立即返回。否则「操作者按了 stop，supervisor 又把它 nudge 回来」会变成无法停止的任务。

**关键点 5：convergence/gate 判据一行不改。**
- 一次 nudge 若以 `end_turn` 结束但没有交付 → `classifyConvergence` 仍判 `not_converged`（`tide-convergence.js:80-83`），tide 继续下一轮。supervisor 没有「洗白」它。
- 交付了但质量差 → gate 判 fail → `blocked`。两条 blocked 的来源在 `evidenceRef` 里可区分（`supervisor` vs `gate`）。

**seed 的供给方向**：`dispatchTask` 持有 `cwd`、`task.baseSha`、`fileWhitelist`，由它构造 `seed()`（复用 `probeDeliverable` 的 git 一次读，`tide-convergence.js:120-200`），通过 `runner.runTask(task, { seed })` 传给 runner；runner 再传给 supervisor。依赖方向是 `server → agent-runner`，不会让 agent-runner 反向依赖 server。

## D6 — 幂等：如何界定「重复执行」的边界

supervisor 不做投机重试，只有串行尝试。四道约束：

1. **绝不并发**：任何时刻只允许一条 prompt 在飞。每次尝试前断言 `status().activeTurns === 0`；不满足就先 cancel→杀进程。这也是 nudge 必须先 cancel 的原因（D2-1）。Temporal 的模型是「上一次尝试被 heartbeat timeout 判死后才重试」，不是同时跑两份。
2. **nudge 只丢尾巴**：cancel 打断的是当前模型调用；已完成的工具调用在 agent transcript 里，不会被重放。重复执行的边界 = 被打断那一步的尾部，不是整个任务。
3. **resume 可能重跑在飞的那一步**：进程内存没了，但 transcript 与磁盘在。LangGraph 的教训是「resume 会把节点从头再跑一遍，interrupt 之前的代码会重跑」，所以 resume/restart 的提示词都要求**先核对现状再动手**，把重复动作的成本压到模型的一次核对，而不是整轮重做。
4. **restart 最多一次 + 副作用点名**：唯一可能「新会话不知道做过什么」的一级；提示词显式点名「发送/提交/删除/发布先确认是否已发生」；tide 侧最终由 gate 看工作区，而不是看模型的自我声明。

**与门面 Idempotency-Key 的关系**（互补，不是替代）：
- 门面层：同一个 `Idempotency-Key` 在 24h 重放窗内返回**首次的完整应答**，不跑第二个回合、不产生第二条计费（`db.js:1764-1773` 的 `bot_event_dedupe` 注释；`docs/wanxing-serving-api.md:70`）。
- 会话层：supervisor 处理的是**已经开始的**那个回合，保证它不被并发重开。
- 两者合起来才是完整答案：外部重放不产生第二回合，内部挂起不产生并行的第二回合。

## D7 — 可观测：每一级、每一次跳过都要有事件

没有事件就没有调参。要求：

```json
{"type":"turn.recovery","sessionId":"…","round":1,"from":"direct","to":"nudge",
 "reason":"no_pulse","idleMs":305000,"openTools":[],"at":…}
{"type":"turn.recovery_skipped","tier":"resume","reason":"no_resume","at":…}
{"type":"turn.recovery_result","tier":"nudge","attempts":2,
 "tiersTried":["direct","nudge"],"skipped":[{"tier":"resume","reason":"no_resume"}],
 "contextPreserved":"full","detection":"pulse","totalMs":…,"stopReason":"end_turn","at":…}
```

- `reason` 枚举：`no_pulse` / `tool_stall` / `hard_cap` / `runtime_gone` / `turn_error:<code>` / `budget_exhausted` / `non_retryable:<code>` / `cancel_unresponsive`。
- `skip` 枚举：`no_cancel` / `no_resume` / `tier_budget_zero`。restart 恒可用（fresh 或 reseed 两种 mode），因此没有 `no_reset` 这个跳过理由。
- `detection` 枚举：`pulse`（有增量通道）/ `hard_cap_only`（无增量通道，只能靠墙钟，如 kernel dsh）。
- 每次**跳过**必须发 `turn.recovery_skipped`：否则「nudge 从未触发」和「nudge 触发了但都成功」在数据上不可区分。
- `createSessionSupervisor` 额外提供进程内 `stats()`：`{direct, nudge, resume, restart, escalated, skipped:{…}}`。tide 每波读一次快照即可回答「nudge 与 restart 各触发多少次」。
- 调参读法：nudge 成功率高 → 多数挂住只是「模型忘了自己在干什么」；resume 高 → 进程/流更容易死；restart 高 → 上游会话在系统性损坏（该查 provider/网关，而不是调阈值）；`skip:no_resume` 高 → 适配器没报 `resume`，梯子在空转。
- 事件走 `onEvent` 回调，内核不落库；tide 写 `task_events`（`recordTaskEvent`），保持「内核不依赖宿主账本」。

## D8 — 被否决的方案

| 方案 | 否决理由 |
| --- | --- |
| 首次 stall 即 SIGKILL（`scripts/acp-drive.mjs:89-97` 今天的行为） | 丢上下文与部分产出；重试从零；把「常态」当异常 |
| 无限等 + 人工巡检 | 0% CPU 的回合可以挂 16 分钟；无人值守不可用 |
| 只在适配器里加超时 | 超时 = 杀；没有保上下文的路径，等于换名字的 kill |
| 每个宿主各写一个 watchdog 脚本 | 策略分散、不可测、每接一个 harness 重写一遍；正是本 change 要消灭的形态 |
| restart-only 梯子 | 能用，但每次都丢对话；nudge/resume 在实际分布里应是多数 |
| 把 supervisor 做成进程管理器（RSS、pod、熔断） | 越界：spawn 策略、pod、计量都是宿主的事；内核只管回合 |

## D9 — 非目标与回滚

**非目标**

- 不判质量（gate）、不判交付（convergence）、不读文本语义。
- 不做工具调用重复检测（OpenHands 的 4/3/3/6 模式）——它是另一个信号族（内容级），需要读 tool args，属于后续独立层；本 change 只做存活级。
- 不做跨任务熔断/降级（那是 worker-slots / fleet 的职责）。
- 不改 ACP 协议、不改 `turn-contract` 的成功语义、不新增任务状态。
- 不自动迁移 `scripts/acp-drive.mjs` 的所有调用方；只把它降级为「旧策略」并指向 supervisor。

**回滚**

- `FACET_TURN_SUPERVISION=off`：`runTurnSupervised` 退化为一次 direct + 硬上限（超时抛错，不 kill、不梯级），与今天行为一致。
- `TIDE_TURN_SUPERVISION=off`：`AcpTaskRunner` 不包装，直接 `adapter.turn`。
- `blocked` 词表项是增量；旧读面不认识时按 `dead` 展示，不改变既有结算路径（`ok` / `failed` / `interrupted` / `cancelled` / `incomplete` 全部照旧）。

## Sources

- Temporal, *What is a Temporal Activity?* — heartbeat、Heartbeat Timeout、Start-To-Close、heartbeat payload 续跑：<https://docs.temporal.io/activities#activity-heartbeat>
- Temporal, *What is a Temporal Retry Policy?* — initial interval / backoff coefficient / max interval / max attempts / non-retryable errors：<https://docs.temporal.io/encyclopedia/retry-policies>
- LangGraph, *Persistence* — checkpoint / super-step / pending writes / fault tolerance：<https://langchain-ai.github.io/langgraph/concepts/persistence/>
- LangGraph, *Interrupts* — `interrupt()` / `Command(resume)` / 节点从头重跑：<https://langchain-ai.github.io/langgraph/concepts/human_in_the_loop/>
- ACP, *Session Setup* — `session/new`、`loadSession` / `session/load`（重放历史）、`sessionCapabilities.resume` / `session/resume`（不重放）、`session/close`：<https://agentclientprotocol.com/protocol/session-setup>
- ACP, *Prompt Turn* — 回合生命周期、`StopReason`、`session/cancel` 必须以 `cancelled` 结束原 prompt、未决 permission 必须回 `cancelled`：<https://agentclientprotocol.com/protocol/prompt-turn>
- Amazon States Language — `TimeoutSeconds` / `HeartbeatSeconds`（heartbeat 必须小于 timeout）、`States.Timeout` / `States.HeartbeatTimeout`、Retry 的 `IntervalSeconds` / `MaxAttempts` / `BackoffRate` / `MaxDelaySeconds` / `JitterStrategy`：<https://states-language.net/spec.html>
- Azure Durable Functions, *Handling errors in orchestrations* — retry policy（max attempts / first interval / backoff / max interval / retry timeout）、custom retry handler 不重试 validation error、durable timer 与 activity 赛跑：<https://learn.microsoft.com/en-us/azure/azure-functions/durable/durable-functions-error-handling>
- OpenHands, *Stuck Detector* — 五类模式与阈值（4 / 3 / 3 / 6）、可自动 halt：<https://docs.openhands.dev/sdk/guides/agent-stuck-detector>
- AutoGen, *Agents / Tool Iterations* — `max_tool_iterations` 作为工具循环的硬上限：<https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/tutorial/agents.html>
- 仓内证据：`agent-runner/harness/dsh.js:447-448, 640-642`（思考心跳与「沉默被读成挂住」的原始注释）；`agent-runner/harness/acp.js:573-617`（单槽收集器）；`acp.js:605-614`（`session/prompt` 无超时）；`packages/facet-kernel/src/dsh.js:88, 103-105, 167-223`（120s 硬超时、无流/无取消）。
