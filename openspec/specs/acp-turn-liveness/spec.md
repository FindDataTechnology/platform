# acp-turn-liveness Specification

## Purpose
**一次 session/prompt 没有期限，是真的无限等。** agent-runner/harness/acp.js:556 #request(method, params, timeoutMs = 0)，:561 只有 timeoutMs > 0 才挂计时器； 而 session/prompt 的调用点 :864 **一个 timeout 参数都不传**——默认 0，永远等。 对比：启动握手有期限（:94 ACP_STARTUP_TIMEOUT_MS()，默认 :87 的 30s，用在 :373/:379）， **回合没有**。这是「同一条线上一半有闹钟、一半没有」。 **取消通道是通的，缺的是扣扳机的人。

## Requirements

### Requirement: 一次 ACP 回合必须带可配的静默期限

`turn()` SHALL 在等待 `session/prompt` 响应期间维护一个基于 `session/update` 到达时刻的静默钟：
自上一条更新起无任何更新、时长达到阈值时，MUST 向该会话发出 `session/cancel`，
并以 `code='TURN_STALLED'` 的**结构化拒绝**结束该回合。阈值 MUST 可由 `ACP_TURN_STALL_MS` 配置，
MUST 有内置默认值（300000ms）；`off`、`0`、空值 MUST 关闭该钟并保持改动前的行为。
MUST NOT 在取消后再无限期等待。

#### Scenario: 静默的代理被取消

- **WHEN** 夹具 agent 收到 `session/prompt` 后不发任何 `session/update`，`ACP_TURN_STALL_MS=200` 时调用 `turn()`
- **THEN** 该 promise 在 200ms 之后的一个宽限窗口内以 `err.code='TURN_STALLED'` 拒绝，
  `err.stalled.reason='stall'`、`err.stalled.lastUpdate=null`、`err.stalled.silentMs>=200`；
  夹具记录到它收到了 `session/cancel`

#### Scenario: 关掉钟就回到旧行为（负向对照）

- **WHEN** 同一夹具在 `ACP_TURN_STALL_MS=off` 下调用 `turn()`，外层只给 1s 预算
- **THEN** 在 1s 内不会因 `TURN_STALLED` 返回；证明该拒绝来自本 change 的钟而不是既有路径

### Requirement: 「思考中」是进展，不是静默

钟的重置判据 MUST 与 `turn()` 既有的 `pulseCount` 语义逐项一致：
`agent_thought_chunk`、`tool_call`、`tool_call_update`、`plan`、`usage_update` 任一到达即视为进展并重置静默钟。
MUST NOT 只用 `agent_message_chunk` 当进展（那会把「正在思考的代理」判成停摆）。

#### Scenario: 持续的思考脉冲不触发取消

- **WHEN** 夹具每 50ms 发一条 `agent_thought_chunk`、持续 1s，`ACP_TURN_STALL_MS=200`
- **THEN** 该回合在 1s 内不被判 `TURN_STALLED`

#### Scenario: 只差「有没有 update」两臂

- **WHEN** 把同一夹具的流量改成不发任何 `session/update`（其余不变）
- **THEN** 200ms 内即 `TURN_STALLED`；两臂唯一差别是 update 的有无

### Requirement: 开着的工具调用使用更宽的阈值

当存在**未闭合**的 `tool_call`（未收到同 id 的 `tool_call_update` 且状态为 `completed|failed`）时，
静默钟的阈值 MUST 改用 `ACP_TURN_TOOL_STALL_MS`（默认 1200000ms）；工具闭合后 MUST 回到
`ACP_TURN_STALL_MS`。结算时 MUST 以 `err.stalled.reason='tool-stall'` 区分。

#### Scenario: 长工具不会被脉冲钟杀掉

- **WHEN** 夹具发一条 `tool_call`（open）后静默，`ACP_TURN_STALL_MS=100`、`ACP_TURN_TOOL_STALL_MS=800`
- **THEN** 回合在约 800ms（而非 100ms）才结算，`reason='tool-stall'`

#### Scenario: 工具闭合后阈值回到脉冲钟

- **WHEN** 夹具先发 `tool_call` 再发 `tool_call_update(status=completed)`，随后静默
- **THEN** 结算发生在约 100ms（`ACP_TURN_STALL_MS`），不是 800ms

### Requirement: 硬顶与取消宽限，任何路径都不许无限等

回合 SHALL 另有一个与进展无关的硬顶 `ACP_TURN_MAX_MS`（默认 3600000ms）：到点 MUST 取消并以
`reason='hard-cap'` 结算。发出 `session/cancel` 之后 SHALL 最多等待 `ACP_TURN_CANCEL_GRACE_MS`
（默认 30000ms）让 agent 自行收敛；宽限用尽 MUST 仍然以 `TURN_STALLED` 结算，
MUST NOT 回到无期限等待。上述两个 env 同样支持 `off`/`0` 关闭。

#### Scenario: 代理不理会取消也能收敛

- **WHEN** 夹具收到 `session/cancel` 后继续不回包，`ACP_TURN_STALL_MS=100`、`ACP_TURN_CANCEL_GRACE_MS=100`
- **THEN** `turn()` 在 `100+100+余量` 内以 `TURN_STALLED` 拒绝，不会挂住

#### Scenario: 只会吐思考的长尾被硬顶收掉

- **WHEN** 夹具持续发思考脉冲但永不结束，`ACP_TURN_MAX_MS=300`
- **THEN** 回合在约 300ms 以 `reason='hard-cap'` 结算

### Requirement: 时钟归属唯一，supervised 路径不被双钟切

`agent-runner/acp-task-runner.js` 的 supervisor 门面在转调 `adapter.turn` 时 MUST 显式传
`stallMs: 0` 与 `hardCapMs: 0`（即「这条回合不归 adapter 的钟管」）。
`turn()` 的优先级 MUST 为「显式参数 > 环境变量 > 内置默认」。MUST NOT 出现两条路径同时对同一回合
发 `session/cancel`。

#### Scenario: 门面把钟关掉

- **WHEN** 用桩 supervisor 构造 `AcpTaskRunner` 并跑一轮，检查门面转调参数的记录
- **THEN** 该次 `adapter.turn` 收到 `stallMs=0`、`hardCapMs=0`

#### Scenario: 默认值两处一致（约定而非 import）

- **WHEN** 对比 adapter 的默认阈值与 `packages/facet-kernel/src/session-supervise.js` 的 `DEFAULT_LIMITS`
- **THEN** `stallMs`、`toolStallMs`、总预算三项数值相等（测试钉住，不制造反向依赖）

### Requirement: facet chat 的失败面必须携带结构化 code

`facet chat --json` 在回合失败时 MUST 在 stdout 追加一行 `{ok:false, error:{code, message}}`，
`code` MUST 取自错误对象（无 code 时为 `'TURN_FAILED'`），进程退出码 MUST 非零。
成功行的既有形状（`ok/text/stopReason/harness/model/sessionId`）MUST NOT 改变。

#### Scenario: 静默失败的信封可被机器读

- **WHEN** 夹具让回合以 `TURN_STALLED` 失败，运行 `facet chat --json --prompt x`
- **THEN** stdout 最后一行 JSON 的 `ok===false`、`error.code==='TURN_STALLED'`，退出码非零

#### Scenario: 成功行不变（负向对照）

- **WHEN** 同一命令在正常回合下运行
- **THEN** 不出现 `ok:false` 行，且原有字段集合与改动前一致

### Requirement: tide 认 stall 为独立结算原因，且不落进环境重试阶梯

`scripts/tide-run-backlog.mjs` 的回合失败分支 SHALL 优先读结构化 `error.code`：
`TURN_STALLED` MUST 记为 settle reason `turn_stalled`、追加一条 `task_events`
`kind='task.turn_stalled'`（`detail` 含 `reason`/`silentMs`/`lastUpdate`），
且 MUST NOT 进入 `envKillByText` / `envKillByStructure` 的重试阶梯。
`server/tide-convergence.js` 的 `settleReasonLabel` SHALL 为 `turn_stalled` 给出一行人读文案。
其他错误码 MUST 保持既有判定（不因本条 change 改变）。

#### Scenario: 静默结算为 turn_stalled 且不重试

- **WHEN** runner 的失败分支收到 `{code:'TURN_STALLED', stalled:{reason:'stall', silentMs:300000}}`
- **THEN** 该卡 settle reason 为 `turn_stalled`，`task_events` 含 `task.turn_stalled`，
  且日志中没有 `环境级回合失败` 的重试行

#### Scenario: 既有错误码行为不变（负向对照）

- **WHEN** 同一分支收到 `{code:'ACP_ERROR'}` 且零增量
- **THEN** 仍走既有环境级重试判定（`ENV_KILL_ATTEMPTS`），证明新分支只拦 `TURN_STALLED`

### Requirement: 不改变排队与 gate 语义

本 change MUST NOT 改变任务状态机、派发顺序、`turn_timeout` 兜底的存在与阈值、或任何 gate 判据。
`TURN_STALLED` 只影响「这一次回合的报告与结算原因」，MUST NOT 影响卡在池子里的位次。

#### Scenario: 状态机与兜底原样

- **WHEN** 跑 `node --test lib/task-ledger.test.js` 与 `node --test server/tide-dispatch.test.js`
- **THEN** 两套件全绿；`TASK_TRANSITIONS` 与 `turnDeadlineMs` 相关断言无改动

#### Scenario: 排队位次不受影响

- **WHEN** 同一台账下，一张卡先因 `TURN_STALLED` 结算、再被重派
- **THEN** 它的 rank 与派发顺序只由 `(modeRank, priority, createdAt, taskId)` 决定，
  与是否 stall 过无关
