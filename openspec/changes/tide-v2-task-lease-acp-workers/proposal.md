# Proposal

## Why

tide 当前把「六岗编制」直接当成运行时拓扑：一波要起六个常驻岗位、走五次 handoff，每个岗位都是一整轮 LLM 上下文注入。代码实施本身可以并行，却被岗位链串行化；91 条在途 change 分成 16 簇、最大簇宽 71 时，时间主要花在岗位切换而不是写代码。同时，执行面只做到「簇级领取」：`wave_claims` 是应用层 `SELECT active → INSERT`，没有数据库级唯一约束；没有心跳、过期回收、重试计数，worker 死掉后任务停在 `active`，多进程并发会双领。ACP 适配器与 worker 池其实已经存在，但 tide 没有用上。

## What Changes

- **波次任务化**：把一条 change（或文件不相交的切片）写成一张 Run Card，按任务而不是按簇派发/领取；任务携带 `wave / cluster / change / repo / base_sha / file_whitelist / acceptance / branch`。
- **领取语义**：调度岗只计算 eligible set、优先级与 WIP，worker 从 offered 集合中原子领取 lease；默认 `offer-claim`，`assign` 作为显式例外（hotfix / 固定顺序）。领取复用既有 `work-claim-lease` 的工作台租约与 `agent-turn-claim` 的 attempt claim，MUST NOT 另造一套 claim 词汇。
- **任务台账**：`fleets.db` 新增 `task_ledger` 与 `task_claims`；对同一 task 的 `active` claim 建 partial unique index；心跳、过期事件、attempt 计数、证据引用都落在台账里。SQLite 是权威，fd-memory 只做状态投影。
- **运行时拓扑**：六岗保留为权限/审计角色，但一波 MUST NOT 要求六个常驻回合；运行时物化为 1 个 conductor（调度 + 主理人权限）、N 个 ACP worker（实施）、以及确定性 gate。`orchestration.mode` 从 `pipeline` 改为 `supervisor`，撤掉五条 handoff 边。
- **ACP 执行**：一个任务一个 ACP session，`session/new {cwd=worktree}` + `session/prompt`；persona 由 `materializeAcpWorkspace` 落到该 worktree 的 CLAUDE.md（ACP 侧 `perSessionPersona: false`）。worker 池复用现有 FIFO 队列、槽位、watchdog 与 `CELL_TASK_WORKER_MAX`，不新写调度器。
- **确定性门优先**：审核/验证先跑机器判据（CI、探针、文件白名单、`openspec validate --strict`）；只有 spec 歧义、方案分叉、验收不明才起短 ACP 审核 session。实施者不得自证完成。
- **pack 真声明**：`agents[].resources.mcpTools` 与实施岗 `harness` 必须真正写进 manifest（当前已发布制品只有 persona，没有这两个字段）；六岗收成 `conductor / worker / gate` 三个运行时 preset，六个权限标签保留。
- **记忆投影（后续）**：fd-memory 增加 `dev` 领域的 `wave` / `change` 键（平台级封闭词表变更），台账状态页作为投影；claim/lease 永不放 memory。

## Capabilities

### New Capabilities

- `tide-task-allocation`: 潮汐波次的任务分片、资格计算、派发/领取、租约与 ACP worker 绑定——复用既有 Run Card、工作台租约与 attempt claim 语义，只定义 tide 层的分配策略与可观测面。

### Modified Capabilities

- `tide-coding-fleet`: 六岗从「运行时六个常驻回合」改为「六个权限角色 + conductor/ACP worker/确定性 gate 的运行时拓扑」；实施岗 harness 与逐岗工具面必须真声明；分簇锁外增任务级 workbench lease；波次台账权威从 fd-memory 改为 SQLite，fd-memory 只做投影。

## Impact

- 代码：`paas/lib/wave-ledger.js`（`task_ledger`/`task_claims`、claim/heartbeat/reap/settle）、`paas/server/worker-slots.js`（tide 任务队列接线）、`paas/agent-runner/harness/acp.js`（复用，不新写适配器）、`paas/agent-runner/compose-acp.js`（worktree persona 物化）、`paas/facet/fleets-routes.js`（wave 块加任务/租约）、`fleet-packs/tide/*`（conductor/worker/gate 与真声明）。
- 数据：`fleets.db` 新增两张表；无库迁移，旧 `wave_claims` 保留给存量波次。
- 依赖：`task-contract`、`work-claim-lease`、`agent-turn-claim`、`worker-leasing` 已在册；不新增执行基础设施。
- 风险：ACP `perSessionPersona: false` 与 `asks: false` 要求 persona 物化、升级走台账；cell 单写者模型下 partial unique index 是并发正确性下限。
