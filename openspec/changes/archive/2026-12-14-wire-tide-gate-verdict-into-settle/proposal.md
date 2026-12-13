# Proposal

## Why

tide 的确定性门（`server/tide-gate.js` 的 `runTideGate`）已经把「完成」定义成 CI / 验收探针 / 文件白名单 / `openspec validate --strict` 四项机器判据的交集，且明确 `unknown` 不折算 `pass`。但这条裁判在生产路径上**没有一个调用者**：全仓只有 `tide-gate.test.js` 引用它。执行侧的真实现是 `server/tide-dispatch.js` 在 worker 回合正常返回后直接 `settleTask(taskId, { reason: "ok" })`，状态机 `running → done`（`lib/wave-ledger.js` 的 `SETTLE_TARGET.ok = "done"`）。

后果是：一个任务的「完成」由它自己的执行者宣告，CI、白名单、验收、strict 校验一次都没跑过。这正好撞上工作区两条硬约束——`verification-chain-must-reach-the-judge`（判定环没走到真正判定的那一环）和 `closed-loop-must-have-probe-and-reader`（gate 没有生产读者、没有定时读者）。gate 文件头那句「the gate is the only lane allowed to turn a task into mergeable evidence」目前是愿望，不是事实。

同时暴露三个同源缺口，都不是新功能，是把已有的东西接上：

1. **验收求值器孤儿**：`server/task-flow.js` 的 `evaluateAcceptance` 能对 machine kinds 读真实文件 / 真实退出码、对 `llm-judged` 无 judge 即 fail-closed，但它只被流程路由 `server/routes/flows.js` 调用；gate 的 `probes.acceptance` 在测试里是假函数。
2. **自转没开机**：`startConductorLoop`（`server/tide-conductor-loop.js`）生产零启动，`server.js` 不 import tide。派发机制在单测和真机脚本里「通电」，在部署上没开机。
3. **心跳关了会双派**：loop 传 `heartbeatMs: 0`，而租约 `LEASE_MS = 3 × HEARTBEAT_MS`。长于 `LEASE_MS` 的真 ACP 回合会被 `reapStaleTasks` 判 `lease_expired`、任务退回 `ready`、同一活再派一次——双写。

为什么现在做：tide 已推到 `integrate/tide` 且有真机 ACP 派发跑通，再往后叠加功能只会让「done 不等于验过」沉淀成事实约定；趁裁判代码还在、未分叉，把它接回执行路径成本最低。

## What Changes

- **`done` 只能由 gate 产生**：worker 回合正常结束只把任务推进到 `ready`（「跑完但没验」），不再直接 `done`。新增 gate 驱动的结算入口：`runTideGate` 返回 `verdict: "pass"` → `ready → done`；`fail` → `ready → blocked`；`unknown` → 留 `ready` 并写 `task_events`，不折叠成任一正常态。`done` 不可由 worker 自达。
- **验收探针接线**：提供 `buildAcceptanceProbe(task)`，把 `task.acceptance` 交给既有 `evaluateAcceptance` 求值，evidence 采集真实 changedFiles / output / exitCode / workspace；`llm-judged` 走注入 judge，无 judge 即 fail-closed（沿用现语义）。gate 的 acceptance 检查不再可被假通过。
- **自转开机与心跳不变量**：常驻路径启动 `startConductorLoop`（先在 boot/自愈里挂，量小）；loop 传真实 `heartbeatMs`，并加一条启动断言 `LEASE_MS ≥ 2 × heartbeatMs`，防再被关成 0 导致双派。
- **字段单源**：`fileWhitelist` / `acceptance` / `baseSha` / `waveId` 这组字段名目前在 `tide-task-card` → 台账列名 → `tide-gate` → `buildTidePrompt` 各处手写，建一个薄常量模块收敛，杜绝 openspec 曾实测的「字段名漂移」（`missingArtifacts` ↔ `missingPrerequisites`）。
- **提示级 / 强制级边界显式化**：在 `buildTidePrompt` 与 gate 的代码注释里写清哪些是提示级契约（worker 可不理）、哪些由 gate 强制；把这条界线从「读代码可推」变成「写在代码里」。
- **gate 登记为链探针**：在 `fd-infra-deploy/tools/chain-probes.json` 登记一条「tide gate 每日对真实在途任务求值、产出 verdict 分布」的探针，四态退出码（pass/fail/unknown/error）。否则「gate 是裁判」自己就是没被验证的断言。

## Capabilities

### New Capabilities

- `tide-verified-completion`: 任务「完成」由确定性 gate 求值产生、而非执行者宣告；含验收探针接线、自转开机与心跳-租约不变量、字段单源、提示级/强制级边界、以及 gate 作为链探针的定时读者。

### Modified Capabilities

- `tide-coding-fleet`: 「完成判据」要求从「标记完成需满足 CI+验收」收紧为「完成状态 MUST 经 gate verdict 产生，执行者 MUST NOT 自证完成」，并把验收求值绑定到真实 `evaluateAcceptance` 而非 prose。

## Impact

- 代码：`server/tide-gate.js`、`server/tide-dispatch.js`（settle 语义拆分）、`lib/wave-ledger.js`（`SETTLE_TARGET` / 新增 gate 结算转移与事件）、`server/tide-conductor-loop.js`（心跳与开机）、`server/task-flow.js`（复用 evaluateAcceptance，不改词表）、`server/tide-task-card.js`（字段单源引用）、boot/自愈入口。
- 数据：`fleets.db` 的 `task_ledger` / `task_events` 新增 gate 结算事件类型；无表结构破坏（`ready` 已是现有状态）。
- 依赖：复用 `task-contract` 的 Run Card 与 `evaluateAcceptance`、`agent-turn-claim` 的终态词表；不新增调度器、不新增验收词表。
- 风险：`SETTLE_TARGET.ok` 的全局语义变更会波及所有读 `status==="done"` 的消费者（看板、console、task 查询、既有测试），落地前须全仓 grep 断言点；loop 开机后会在真实波次上产生写入，需确认 wave 过滤与 includeWave 的默认口径。
- 与在途 change 的关系：`tide-v2-task-lease-acp-workers`（在途）的 `tide-task-allocation` delta 已声明「完成由证据包判定、审核与实施分离」的原则，本 change 是它在运行时的**落地接线**，不与其冲突，但两者若并行实施须先合其一再合另一，避免同时改 `tide-dispatch.js`。
