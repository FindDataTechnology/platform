---
story: none
story_exempt_reason: "纯工具/测试基建：tide.yaml v3 现有九条故事里没有「回合内无进展怎么办」这一条——最接近的 us-tide-ledger-answers-anytime 说的是台账读面能答「卡在哪」，不是「回合卡住时谁去取消它」。补故事须主人先批蓝图修订，本轮 out_of_scope（蓝图已定稿，只有提案岗能提修订且须单独立 change）"
---
# Proposal: add-acp-turn-watchdog

## Why（交接事实，逐条复核）

1. **一次 `session/prompt` 没有期限，是真的无限等。** `agent-runner/harness/acp.js:556`
   `#request(method, params, timeoutMs = 0)`，`:561` 只有 `timeoutMs > 0` 才挂计时器；
   而 `session/prompt` 的调用点 `:864` **一个 timeout 参数都不传**——默认 0，永远等。
   对比：启动握手有期限（`:94` `ACP_STARTUP_TIMEOUT_MS()`，默认 `:87` 的 30s，用在 `:373`/`:379`），
   **回合没有**。这是「同一条线上一半有闹钟、一半没有」。
2. **取消通道是通的，缺的是扣扳机的人。** `session/cancel` 通知两条路都已实现：
   `:928`（`releaseSession` 里 best-effort 取消）与 `:964-968`（`cancelTurn`，未知会话按名拒绝）。
   但两者都只在**回合之外**被调用——回合卡住时，没有任何东西会在中途发它。
3. **现有的「兜底」在两层之外，而且不是取消。** `server/tide-dispatch.js:551-566` 用
   `Promise.race([body(), deadline])` 给回合一个期限，注释自述「The timer does not kill the adapter
   process」——它只是**停止等待**，底层那一轮还在跑、还占着会话槽。
   `server/tide-convergence.js:43` 的默认期限是 20 分钟，claude 车道 40 分钟
   （`scripts/tide-run-backlog.mjs:2733-2738`）。在这 20/40 分钟里，操作者拿到的是零信息。
4. **默认路径恰好是没有看门狗的那条。** `scripts/tide-run-backlog.mjs:2648`
   `runnerKind = arg("runner", "facet")`——**默认 facet**。走 facet 时是
   `facet/cli/facet.js:6877` → `packages/facet-kernel/src/session.js:168` 的 `adapter.turn`，
   这条链**没有** supervisor；只有 `--runner acp`（`:2879-2883` → `AcpTaskRunner`）才在
   `agent-runner/acp-task-runner.js:116` 挂上 `createSessionSupervisor`。
   即：**带看门狗的分级恢复已经存在**（`packages/facet-kernel/src/session-supervise.js:42-47`
   的 stall 5min / tool 20min / attempt 30min / grace 30s，`:9-12` 的五级 tier），
   只是 fleet 的默认车道不在它上面。
5. **台账证明「这不只是理论」。** `~/.facet/tide.db`（2026-12-13 只读采样）：
   `task.settled` 的原因分布 `ok 170 / incomplete 10 / interrupted 7 / failed 6`，
   含 `turn_timeout` 字样的 `task_events` **9 条**。这 9 条里，**没有一条能区分**
   「代理静默 20 分钟」与「代理勤勤恳恳干了 20 分钟被闸切断」——因为判据只是一个
   round 级的计时器，不带任何进展信号。
6. **参照语义（本机未取证）**：交接称 acpx 的 `withOwnedDirectSession` 用 timeoutMs + TimeoutError，
   `waitForSessionUpdateDrain(idleMs, timeoutMs)` 按更新流空闲判完成；`package.json:70` 钉
   `acpx 0.23.0`。本机 `node_modules` 无 `acpx`（`require('acpx/package.json')` 失败），
   该条按 recon 纪律记为**未取证**，不作为本 change 的依据，只作为「业界同形状」的注脚。

**边界**：本条管**回合内无进展**；`add-tide-work-pool-ordering` 管**回合前排第几**。两条互不依赖
（本条不读 pool、不改排序），但同波实施。

## What Changes

1. **adapter 层加两个钟**（`agent-runner/harness/acp.js`，`turn()` 内）：
   - **脉冲钟** `ACP_TURN_STALL_MS`（默认 300000，即 5min）：自上一条 `session/update` 起无任何更新
     达阈 → 发 `session/cancel` → 结算 `TURN_STALLED`。
   - **工具钟** `ACP_TURN_TOOL_STALL_MS`（默认 1200000，即 20min）：有**未闭合的 `tool_call`** 时
     用这个更宽的阈值（长构建/长命令不是停摆）。闭合判定用 `tool_call_update` 的 `completed|failed`。
   - **硬顶** `ACP_TURN_MAX_MS`（默认 3600000，即 60min）：无论有无更新，到点即取消并结算
     （`reason='hard-cap'`）。它拦的是「一直吐思考」的长尾，不是主路径。
   - **取消宽限** `ACP_TURN_CANCEL_GRACE_MS`（默认 30000）：发出 cancel 后等 agent 自己把
     prompt 结掉的时间；超时仍以 `TURN_STALLED` 结算（**绝不再无限等**）。
   - 四个 env 都按 `:91-94` 的 `envInt` 形状读；额外接受 `off`/`0` 表示**关掉该钟**（`envInt` 的
     `n > 0` 会把 0 当未设置，所以这里要一个显式的「关」拼写）。
2. **`TURN_STALLED` 是结构化失败，不是字符串。** 错误对象带 `code: 'TURN_STALLED'` 与
   `stalled: { reason: 'stall'|'tool-stall'|'hard-cap', lastUpdate, silentMs, thresholdMs, pulses }`。
   `lastUpdate` 是最后一条 `session/update` 的 `sessionUpdate` 类型（没有就是 `null`），
   `silentMs` 是静默时长。
3. **「思考中」不算无进展。** 脉冲钟与 `turn()` 里既有 `pulseCount` 用**同一套判定**
   （`:827-831`：`agent_thought_chunk`/`tool_call`/`tool_call_update`/`plan`/`usage_update` 都是进展）。
   一次思考脉冲就把脉冲钟清零；只有**零更新**才计静默。这与 `:888-897` 的既有语义一致
   （「thought-only 回合是在思考，不是静默失败」）。
4. **时钟归属明确，避免双钟竞态。** `agent-runner/acp-task-runner.js:28` 的
   `adapterSupervisor` 门面在转调 `adapter.turn` 时 MUST 传 `stallMs: 0, hardCapMs: 0`——
   supervised 路径由既有 supervisor 拥有时钟（它已经有 tier 阶梯），adapter 不再插一手。
   未监督路径（facet chat、`tide dispatch` 默认 runner）由 adapter 自己的钟兜住。
5. **facet chat 的失败面带上结构化 code。** `facet/cli/facet.js` 在 `--json` 下，回合失败时
   MUST 在 stdout 打一行 `{ok:false, error:{code, message}}` 并保持非零退出码；
   `code` 取自错误对象（如 `TURN_STALLED`）。今天失败是抛异常 + 人读文本，调用方只能拿正则猜。
6. **tide 侧认这家人。** `scripts/tide-run-backlog.mjs` MUST 在 facet-chat 失败分支**先读结构化
   `error.code`**，`TURN_STALLED` → settle reason `turn_stalled`（新，与 `turn_timeout` 并列）、
   `task_events` 记一条 `task.turn_stalled`（带 `reason`/`silentMs`/`lastUpdate`），
   **MUST NOT** 落进 `envKillByText`/`envKillByStructure` 的无脑重试阶梯
   （`scripts/tide-run-backlog.mjs:2794-2812`）——静默不是环境抖动，重试同一段静默只会再花 20 分钟。
   `server/tide-convergence.js` 的 `settleReasonLabel` 加一行人读文案。
7. **分层保留**：`--turn-deadline-ms`（20/40min）继续作为**进程级兜底**，本 change 不动它；
   stall（分钟级）在它之前结算，二者不互相替代。

**不做**：不改 supervisor 的 tier 阶梯、不改 `TASK_TRANSITIONS`、不改派发顺序、不改 gate 判据、
不给 dsh harness 加同样的钟（dsh 的失败面是 `-32005`，形态不同，另案）。

## Capabilities

### New Capabilities

- `acp-turn-liveness`: 一次 ACP 回合的活性契约——脉冲钟/工具钟/硬顶三个阈值与环境变量、
  `TURN_STALLED` 的结构化形状、`session/cancel` 的实际发出与取消宽限、时钟归属
  （supervised 路径关掉 adapter 钟）、facet chat 的结构化失败面、tide 侧的 settle 证据与
  「不落进环境重试阶梯」的判定。

### Modified Capabilities

（无。`acp-runtime` / `tide-gate` 的既有 Requirement 不被改写；本条只加一条新能力与两处输出面。）

## 判据（每条带负向对照）

- **静默真的会被取消**：夹具 agent 收到 `session/prompt` 后**什么都不回**，
  `ACP_TURN_STALL_MS=200` 下 `turn()` 在 ~200-400ms 内以 `code='TURN_STALLED'` 拒绝，
  `stalled.reason='stall'`、`stalled.lastUpdate=null`、`silentMs>=200`；
  夹具记录它收到了 `session/cancel`。负向对照：同一夹具在 `ACP_TURN_STALL_MS=off` 下
  该回合不会在 200ms 内返回（只由外层超时收尾），证明钟是这条 change 加的。
- **思考不算停摆**：夹具每 50ms 发一条 `agent_thought_chunk`，`ACP_TURN_STALL_MS=200` 下
  回合在 1s 内**不被**判 `TURN_STALLED`；负向对照：把同样流量改成**什么 update 都不发**，
  200ms 内即 `TURN_STALLED`——两臂只差 update 的有无。
- **开着的工具用宽阈值**：夹具发 `tool_call`（open）后静默，`ACP_TURN_STALL_MS=100`、
  `ACP_TURN_TOOL_STALL_MS=800`，回合在 ~800ms（不是 100ms）才结算，`reason='tool-stall'`；
  负向对照：补一条 `tool_call_update(status=completed)` 后再静默，回到 100ms 阈值。
- **取消后限时结算**：夹具收到 `session/cancel` 后**继续不回**，`ACP_TURN_CANCEL_GRACE_MS=100`
  下总耗时不超 `stall + grace + 余量`（实测上限断言），仍以 `TURN_STALLED` 结算——不会二次无限等。
- **supervised 路径不被双钟切**：构造 `AcpTaskRunner` 并把 supervisor 注入为桩，
  断言门面转调 `adapter.turn` 时带的 `stallMs`/`hardCapMs` 为 0；
  负向对照：直接把 `turn()` 的参数删掉，该断言失败。
- **tide 不重试静默**：runner 的失败分支喂一个 `{code:'TURN_STALLED'}` 信封，
  断言 settle reason 是 `turn_stalled`、`task_events` 有 `task.turn_stalled`、且**没有**进入
  `ENV_INFRA_ERROR` 重试分支（对照：喂 `{code:'ACP_ERROR'}` 时仍走既有重试阶梯）。
- **回滚**：`ACP_TURN_STALL_MS=off ACP_TURN_MAX_MS=off` 下，`test/acp-thought-pulse.test.mjs`
  与 `agent-runner` 既有 ACP 套件全绿（老行为逐字节相同）。

## Impact

- **paas-tide 仓**：`agent-runner/harness/acp.js`（三个钟 + `TURN_STALLED`）、
  `agent-runner/acp-task-runner.js`（门面传 0）、`facet/cli/facet.js`（`--json` 失败信封）、
  `scripts/tide-run-backlog.mjs`（结构化 code 优先 + `turn_stalled` settle + 事件）、
  `server/tide-convergence.js`（人读文案）、新增测试 `test/acp-turn-watchdog.test.mjs` +
  夹具 `test/fixtures/silent-acp-agent.mjs`（可在既有 `test/fixtures/pulse-acp-agent.mjs` 上加开关）。
- **不改**：`packages/facet-kernel/src/session-supervise.js`（tier 阶梯原样）、
  `lib/wave-ledger.js`（不动状态机）、`server/tide-dispatch.js` 的 `turn_timeout` 兜底、
  任何 gate 判据。
- **接线面**：`agent-runner/harness/acp.js` 被 facet chat 与 tide 的 raw-acp 两条路共用
  （`facet/cli/facet.js:5936-5937` 自述「The adapter class is the host's
  (agent-runner/harness/acp.js)」），所以一处改动同时覆盖默认车道与 A/B 车道。
- **风险**：脉冲钟可能误杀「长工具无更新」的回合。处置：工具钟（20min）默认比脉冲钟宽 4 倍，
  且只在 `tool_call` 未闭合时启用；硬顶 60min 高于 tide 的 20/40min 兜底，正常车道碰不到它。
- **台账证据**（2026-12-13 只读采样）：`turn_timeout` 相关 `task_events` 9 条；
  settle 分布 `ok 170 / incomplete 10 / interrupted 7 / failed 6`——静默与「干得久」今天同形。
- **acpx 参照未取证**：本机无 `acpx` 模块，`package.json:70` 只是声明；该条不进判据。
