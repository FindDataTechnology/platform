# agent-session-recovery Specification

## Purpose
TBD - created by archiving change agent-session-supervisor. Update Purpose after archive.

## Requirements

### Requirement: 回合恢复按上下文保全度分级

会话层 SHALL 为每个逻辑回合提供固定顺序的恢复阶梯：`direct → nudge → resume → restart → escalated`。任一级 settle 即停止，MUST NOT 在更便宜且前置条件成立的级可用时跳过它直接使用更贵的级。每一级 MUST 声明它保留什么、丢失什么：`direct` 全保；`nudge` 保留 agent 侧会话与进程内存；`resume` 保留 agent 侧会话与工作区、丢失进程内存；`restart` 只保留工作区与证据种子；`escalated` 不保留并如实失败。

#### Scenario: 挂住的回合被 nudge 而不是被杀

- **WHEN** 一个回合超过 `stallMs` 无任何存活脉冲且进程仍在（`activeTurns > 0`）
- **THEN** supervisor 先尝试 nudge（同一 sessionId），MUST NOT 以杀进程作为第一反应；只有 nudge 失败才进入下一级

#### Scenario: 首回合正常 settle 不触发恢复

- **WHEN** `direct` 回合在阈值内 settle 且 `stopReason` 非 `cancelled`
- **THEN** 返回 `tier: "direct"`、`attempts: 1`，不执行任何恢复级，也不产生任何 `turn.recovery` 级切换事件

#### Scenario: 阶梯顺序不可倒置

- **WHEN** 适配器同时支持 cancel 与 resume，且 direct 挂住
- **THEN** 尝试序列 MUST 是 nudge 在 resume 之前；若 nudge 成功，resume MUST NOT 被执行

### Requirement: Stall 判据以存活脉冲为主、墙钟为辅

“Stall” SHALL 由存活脉冲判定，而不是由总时长判定。以下任一 MUST 重置脉冲时钟：文本增量、思考心跳（无文本的 pulse）、`tool_call` / `tool_call_update`、`plan`、`usage_update`。墙钟上限仅作为兜底：单次尝试 SHALL 有 `attemptTimeoutMs` 硬顶，跨级 SHALL 有 `totalBudgetMs` 总预算。存在未闭合工具调用时，阈值 SHALL 切换为更长的 `toolStallMs`。

#### Scenario: 慢但流式的回合不被判挂

- **WHEN** 回合总时长超过 `stallMs`，但每 `< stallMs` 就有一个文本增量
- **THEN** 该回合 MUST NOT 被标记为 stalled，`tier` 保持 `direct`

#### Scenario: 思考心跳算存活

- **WHEN** 模型在首字节前只发思考脉冲（如 dsh 的 `onDelta(null, true)` 或 ACP 的 `onPulse("thought")`），没有文本
- **THEN** 脉冲时钟被重置；只要间隔小于 `stallMs`，MUST NOT 触发 nudge

#### Scenario: 工具在跑时用工具时钟

- **WHEN** 已观察到 `tool_call` 但尚未观察到其 terminal `tool_result`，且无脉冲的时长超过 `stallMs` 但小于 `toolStallMs`
- **THEN** MUST NOT 判为 stalled；只有超过 `toolStallMs` 才触发

#### Scenario: 持续吐字但不结束的回合被硬顶截断

- **WHEN** 回合持续产生脉冲但总时长达到 `attemptTimeoutMs`
- **THEN** 该次尝试以 `hard_cap` 结束并按阶梯进入下一级；MUST NOT 无限等待

#### Scenario: 等外部回答不算挂住

- **WHEN** 回合因 `onAsk`（或等价的权限请求）阻塞，且当前时间仍在 ask 的 `deadlineAt` 之前
- **THEN** 脉冲时钟暂停，MUST NOT nudge；deadline 过后恢复计时

### Requirement: nudge 先取消再单条续问

nudge SHALL 在同一个 sessionId 上执行，且 MUST 先 `cancel` 在飞回合、等它以 `cancelled` settle 并收下 partial 文本，再发**唯一一条**续问。MUST NOT 在同一会话上并发两条 `session/prompt`。若 cancel 在 `cancelGraceMs` 内未使原回合 settle，SHALL 判定该进程不可用、杀掉并跳到 resume，MUST NOT 再发 nudge prompt。

#### Scenario: 取消后只用一条 prompt 续问

- **WHEN** direct 回合挂住且适配器支持 cancel
- **THEN** supervisor 发出一次 cancel，原回合以 `stopReason: "cancelled"` settle，partial 文本被收下；随后只发一条 nudge prompt，且其 sessionId 与原回合相同

#### Scenario: cancel 无响应则杀进程而不是叠第二条 prompt

- **WHEN** cancel 发出后原回合在 `cancelGraceMs` 内仍未 settle
- **THEN** supervisor MUST 杀掉该进程并进入 resume 级；MUST NOT 在原回合仍在飞时发第二条 prompt

#### Scenario: cancel 期间原回合自己完成了

- **WHEN** cancel 发出后原回合以非 `cancelled` 的 `stopReason` settle
- **THEN** 该结果按 `direct` 返回，不记作 nudge 成功，也不消耗 nudge 预算

### Requirement: resume 必须证明会话已重挂

resume SHALL 只在该适配器报告支持会话重挂（`resume` 能力为真）时尝试；尝试前 SHALL 停掉旧进程。回合结果 MUST 携带 `resumed` 取值（`resume` / `load` / `new`，或缺失）。`resume`/`load` 记为 `contextPreserved: "verified"`；`new` 或缺失 MUST 记为 `"lost"` / `"unverified"`，MUST NOT 宣称会话已保住。`session/resume` 与 `session/load` 的选择 MUST 按 agent 在 initialize 中宣告的能力分别门控，不得用其一冒充另一。

#### Scenario: 重挂成功被标为 verified

- **WHEN** 适配器在 initialize 宣告 `sessionCapabilities.resume`，且持久化 sessionId 存在
- **THEN** 新进程发 `session/resume`，回合结果 `resumed: "resume"`，`contextPreserved: "verified"`

#### Scenario: 静默新建不得冒充重挂

- **WHEN** 适配器没有可用的持久化 sessionId、或 `session/resume` 失败而 fallback 到新会话
- **THEN** 结果 MUST 标记 `resumed: "new"` 且 `contextPreserved: "lost"`；恢复提示词仍 MUST 携带种子与任务摘要，不得变成裸重试

#### Scenario: 只宣告 loadSession 的 agent 走 load 而不是 resume

- **WHEN** agent 的 initialize 只宣告 `loadSession`、未宣告 `sessionCapabilities.resume`
- **THEN** 适配器 MUST 发 `session/load`（或直接新建），MUST NOT 发 `session/resume`

### Requirement: restart 必须以证据种子重开

restart SHALL 以新会话执行，且提示词 MUST 包含四类证据：宿主注入的工作区状态（改动文件/`git status`）、最后可见输出、原任务摘要、已尝试过的级。MUST NOT 只把原 prompt 原样再发一次。当适配器同时支持 `resume` 而不支持 `reset` 时，restart MUST 标注 `mode: "reseed"` 且 `contextPreserved: "unverified"`，MUST NOT 声称是全新会话。

#### Scenario: 种子含证据而非裸提示

- **WHEN** 进入 restart 级且宿主提供了 `seed`
- **THEN** restart prompt MUST 含工作区改动、最后输出、任务摘要与已试级；断言这三类证据在 prompt 中出现

#### Scenario: 无 reset 的适配器只能 reseed

- **WHEN** 适配器 `resume === true` 且 `reset === false`
- **THEN** restart 结果 MUST 标 `mode: "reseed"`、`contextPreserved: "unverified"`

### Requirement: 耗尽必须诚实 escalate 并落 blocked

所有可用级耗尽时，supervisor SHALL 抛出结构化 `TURN_ESCALATED`（含 `tiersTried`、`skipped`、`attempts`、`totalMs`、`lastStopReason`、`lastError`），MUST NOT 返回伪造文本、伪造 `stopReason`、或把最后一次 `cancelled` 当成功。宿主派发侧 MUST 把 escalated 回合结算为 `blocked`（不是 `done`、不是 `failed`），并记录恢复证据。非可重试错误 MUST 立即 escalate，不进入梯级。外部取消 MUST 原样返回 `cancelled`，MUST NOT 被恢复逻辑重跑。

#### Scenario: 全级耗尽 → blocked，不是 done

- **WHEN** 所有可用级（direct、nudge、resume、restart，其余因能力跳过）都未能 settle
- **THEN** 抛 `TURN_ESCALATED`；tide 任务结算为 `blocked`，`status ≠ done`，且 `evidenceRef` 保留各级与原因

#### Scenario: 非可重试错误不重试

- **WHEN** direct 回合以认证失败、provider 不全、cwd 不匹配或能力不支持等非可重试错误结束
- **THEN** supervisor MUST 直接 escalate，`reason` 为 `non_retryable:<code>`，MUST NOT 执行 nudge/resume/restart

#### Scenario: 外部取消是终态

- **WHEN** 回合以 `cancelled` 结束，且该 cancel 不是 supervisor 自己发出的
- **THEN** supervisor MUST 原样返回 `cancelled`，MUST NOT 进入任何恢复级

### Requirement: 每一级与每一次跳过都可计数

每一次级切换 MUST 发出 `turn.recovery` 事件（含 `from` / `to` / `reason` / `idleMs` / `openTools`）；每一次因能力或预算跳过 MUST 发出 `turn.recovery_skipped`（含 `tier` / `reason`）；每次逻辑回合结束 MUST 发出 `turn.recovery_result`（含最终 `tier`、`attempts`、`tiersTried`、`skipped`、`contextPreserved`、`totalMs`、`stopReason`）。supervisor SHALL 提供进程内分级计数（`stats()`），使「nudge 与 restart 各触发多少次」可被读取。

#### Scenario: 跳过也要留痕

- **WHEN** 适配器不支持 resume，梯级越过该级
- **THEN** MUST 发出一条 `turn.recovery_skipped`，`reason: "no_resume"`；MUST NOT 静默跳过

#### Scenario: 分级计数可读

- **WHEN** 一个 supervisor 实例处理了若干回合
- **THEN** `stats()` MUST 返回每一级的成功次数与 skipped 原因计数，且与事件流一致

### Requirement: 能力缺失时降级梯子而非假装执行

梯级计划 MUST 由 `session.capabilities().control`（cancel / resume / reset）生成，而不是由配置里写死的次数生成。缺少 cancel 时 MUST NOT 尝试 nudge；缺少 resume 时 MUST NOT 尝试 resume。restart 恒可用，但 MUST 按能力标注两种 mode：`reset` 可用或 `resume` 不可用时为全新会话（`contextPreserved: "none"`）；`resume` 可用而 `reset` 不可用时为 `reseed`（可能重挂，标 `unverified`）。适配器没有增量脉冲通道时，结果 MUST 标 `detection: "hard_cap_only"`，MUST NOT 声称自己按脉冲检测。

#### Scenario: kernel dsh 的梯子底在 restart

- **WHEN** 适配器报告 `stream: false`、`cancel: false`、`resume: false`（如 `packages/facet-kernel/src/dsh.js`）
- **THEN** nudge 与 resume MUST 被跳过并记录 `no_cancel` / `no_resume`；唯一可用的恢复级是 restart（seeded），耗尽后 escalate

#### Scenario: 宿主 dsh 的 resume 未验证

- **WHEN** 适配器 `resume: true`、`reset: false`（如 `agent-runner/harness/dsh.js` 按 id 懒续接）
- **THEN** resume 结果 MUST 标 `unverified`；restart MUST 标 `reseed`

### Requirement: 恢复串行执行且重复副作用有上界

同一逻辑回合的任意两次尝试 MUST NOT 并发执行。每次尝试前 SHALL 断言上一回合已 settle 或进程已被杀（`activeTurns === 0`）；不满足时 MUST 先 cancel 并杀进程再继续。nudge MUST 只中断当前模型调用、不得重放已完成的工具调用。restart MUST 最多一次，且提示词 MUST 要求先核对现状、点名有副作用的动作。supervisor MUST NOT 为同一次逻辑回合启动并行的投机尝试。

#### Scenario: 不允许两条 prompt 同时在飞

- **WHEN** 上一回合尚未 settle 且进程未被杀
- **THEN** supervisor MUST NOT 发下一条 prompt；必须先 cancel→（必要时）杀进程

#### Scenario: restart 最多一次

- **WHEN** restart 级也失败
- **THEN** MUST 直接 escalate；MUST NOT 再 restart 第二次

#### Scenario: restart 提示词点名副作用

- **WHEN** 进入 restart 级
- **THEN** prompt MUST 包含「先核对现状、不要重做已完成工作、有副作用的动作先确认是否已发生」的要求

### Requirement: 恢复与 tide 的 attempt / 轮 / 闸门模型组合

supervisor SHALL 工作在一轮（round）之内、不新增 attempt、不消耗收敛轮次。恢复期间派发侧的 claim heartbeat 照常续租，supervisor MUST NOT 自行读写任务租约或账本。恢复后的 `stopReason` MUST 原样交给收敛判定；supervisor MUST NOT 改写交付结论。

#### Scenario: 恢复成功仍由收敛判交付

- **WHEN** nudge 后回合以 `end_turn` 结束，但工作区没有白名单交付
- **THEN** `classifyConvergence` 仍判 `not_converged`，tide 继续其轮次；supervisor 不得把它标成成功交付

#### Scenario: 恢复不重新 claim

- **WHEN** 一轮内发生 nudge/resume/restart
- **THEN** 任务 `attempt` 不变、claim 不重开、`TIDE_CONVERGENCE_ROUNDS` 不被消耗

#### Scenario: 恢复期间租约不丢

- **WHEN** 恢复总时长超过 `LEASE_MS` 但短于 `totalBudgetMs`
- **THEN** 派发侧的 heartbeat MUST 持续续租，任务 MUST NOT 因 lease_expired 被 reap
