# Design

## Context

见 proposal.md - Why。三处现状约束本设计的形状：

1. `settleTask`（`lib/wave-ledger.js:1133`）用 `SETTLE_TARGET` 把终态 reason 映射到目标状态，「ok → done」是所有读者认定完成的唯一入口。任务状态机 `TASK_TRANSITIONS` 是显式封闭边集，`running: ["done","failed","ready","blocked"]` 已存在，所以「跑完回 ready」不需要新状态。
2. `runTideGate`（`server/tide-gate.js:22`）是纯函数：输入 task / evidence / probes，输出 verdict + 每项检查。它不碰库、不碰时钟，接线方负责喂 evidence 与 probes、负责落库。
3. `evaluateAcceptance`（`server/task-flow.js:384`）已 fail-closed：无 judge 的 `llm-judged` 判 `unknown`，machine kind 不可求值判 `unknown`，evidence 走真实文件/退出码。

## Goals / Non-Goals

**Goals:**

- 让 `done` 成为 gate `pass` 的唯一产物，执行回合不能自达。
- 让 gate 的 acceptance 检查用真求值器，而非测试假函数。
- 让自转在部署上是事实（loop 开机），并封死「关心跳导致双派」。
- 任务字段名有唯一来源；提示级/强制级边界写在代码里。
- gate 自己成为被定时观测、四态可判的链探针。

**Non-Goals:**

- 不搬 openspec 的人审仪式（propose→apply→sync→archive 的人工签字闸）。tide 是无人值守自动跑，人工闸是错配；机器判据优先、判不了才起短审核 session，这条已是答案。
- 不改 acceptance 词表（`CARD_ASSERTION_KINDS` 已够用且 fail-closed）。
- 不新写调度器、不新写验收求值器、不新造 claim/状态词。
- 不改 `tide-v2-task-lease-acp-workers` 的在途 delta；本 change 是它的运行时接线。

## Decisions

**D1：拆 `settleTask` 的「回合结束」与「任务完成」两件事。**
worker 回合正常返回 → 新增 `settleAttempt(taskId, {reason:"ok"})`（或把 `settleTask` 的 `ok` 目标从 `done` 改 `ready`），保留「关闭 claim + 回 ready」；另设 `completeTask(taskId, {gate})`：校验 `gate.verdict==="pass"` 且每项检查 `pass`，才 `ready → done`，否则按 verdict 走 `blocked` 或留 `ready` 写事件。

- 备选（否）：保留 `settleTask.ok→done`、在 dispatch 里 settle 前先跑 gate。否决理由：把判定塞进执行路径会绑死「谁在跑」，且 `mergeTideTask` 的「conductor 只认 gate pass」需要 `done` 本身带门证据，只改调用点不解决问题。
- 备选（否）：新增 `verified` 状态再转 `done`。否决理由：状态机与所有读者都要多认一态，收益不抵成本。

**D2：gate 结算以 `task_events` 为证据面，不新增表。**
`completeTask` 写 `task.gate_settled` 事件，payload 带四项检查各自 `{id,status,reason,evidence}` 与总 verdict。`task_ledger.evidence_ref` 存该次 gate 的紧凑引用（verdict + 检查状态摘要 + runId/url），不存整包（整包在 events）。

**D3：验收探针 = `buildAcceptanceProbe`。**
`buildAcceptanceProbe(task, evidence)` 调 `evaluateAcceptance(task.acceptance, evidence, {judge})`，把返回的 `outcome` 与 `failed/unknown` 映射成 gate `acceptance` 检查要的 `[{id,status,evidence}]`（`pass`/`fail`/`unknown` 一一对应，`outcome` 汇总）。evidence 由调用方采集：`changedFiles`（git diff 白名单集）、`output`（回合文本）、`facts.exitCode`（真机跑出的退出码）、`facts.workspace`（worktree 路径）。judge 由配置注入；无 judge 时 `llm-judged` 保持 `unknown`。

**D4：心跳-租约不变量，启动即断言。**
`startConductorLoop` 增加校验：`LEASE_MS ≥ 2 × heartbeatMs` 且 `heartbeatMs > 0`，否则 throw 并点名。loop 默认传 `HEARTBEAT_MS`（不再传 0）。这条不变量做成纯函数 `assertLeaseInvariant({leaseMs, heartbeatMs})` 便于单测。

**D5：字段单源 = 薄常量模块。**
新增 `server/tide-task-fields.js` 导出 `TASK_FIELDS`（`fileWhitelist`/`acceptance`/`baseSha`/`waveId`/`clusterId`/`changeId`/`repo`/`branch` 等）及卡片↔台账的映射常量。`tide-task-card`、`wave-ledger` 的 row→task 映射、`tide-gate` 读取、`buildTidePrompt` 都引用它。不建 Zod schema（现有校验已是手写且够用），只收敛字符串。

- 理由：openspec 实测过「字段名漂移」，其“双面同源”只防文本不防字段名。tide 这组字段散在四层，正是同款盲区。

**D6：提示级/强制级注释。**
`buildTidePrompt` 的交付纪律段上加注释，标 `[advisory]`：worker 可不必遵守；`tide-gate.js` 顶部注释已声明强制面，补一句指向 prompt 的 advisory 面，建立双向可达的边界说明。

**D7：gate 链探针。**
在 `fd-infra-deploy/tools/chain-probes.json` 登记 `tide-gate` 探针：CronJob 在集群内跑一小段脚本，读当前 open 波次的在途任务，对每个跑 `runTideGate`（喂真 probes），输出 verdict 分布，退出码四态：全 pass→0、任一 fail→1、任一 unknown→2、探针自身 error→3。证据取 gate 原生返回，不改写。

## Risks / Trade-offs

- **`SETTLE_TARGET.ok` 语义变更波及面**：任何断言 `status==="done"` 的读者（看板、console、task 查询、既有测试）都要跟着改认「gate 结算后的 done」。缓解：落地前全仓 grep `"done"` 断言点；本 change 的 tasks 第一步就是枚举消费者。
- **loop 开机产生真实写入**：开机会对 open 波次产生 offer/dispatch/settle。需先确认 `includeWave` 默认口径与 wave 的 open 集合，避免对不该跑的波次自转。缓解：开机先用显式 includeWave 白名单跑一轮观察。
- **gate 探针的 evidence 质量**：探针要喂真 probes 才能给出真裁决；fake probes 会让探针变绿但其实没判。缓解：探针自证——必须能在一个故意越界的真任务上判出 fail（`criterion-must-fire-on-real-data` 的负例自证）。
- **与 `tide-v2-task-lease-acp-workers` 并行实施冲突**：两者都改 `tide-dispatch.js`。缓解：串行合入，先合其一。
