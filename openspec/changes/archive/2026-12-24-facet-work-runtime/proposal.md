---
lane: deep
stories: [us-facet-work-runtime]
---

## Stories

- us-facet-work-runtime — FACET 本地任务执行面：`facet work` 声明、定时、经 ACP harness 真执行

# Proposal: facet-work-runtime — FACET 本地任务执行面

## Why

- **用户定位（2026-12-23）**：循环任务不应跑在豆包客户端，也不应继续由 Tide 自建 launcher / slot-worker / 限额等基础设施承担。FACET 必须有「创建、调度、暂停、恢复、重跑、查账」的任务执行机制；Tide 只保留领域编排（blueprint/change/card/gate/admit/wave/steward/worktree/evidence），执行统一调用 FACET。
- **已有底座，但缺产品面**：`packages/facet-kernel/src/work.js` 已实现 host-agnostic work route（Run Card、`WORK_STATES`、cron/at/every、tick CAS lease、dispatch、evidence、executor registry、local ledger）；`openspec/specs/facet-work-route/spec.md` 已定义契约。但当前只有低层 `packages/facet-kernel/bin/facet-kernel.mjs` driver：`createHarnessExecutor` 直接 `adapter.start()/turn(prompt)/stop()`，与 `AcpHarnessAdapter.turn(sessionId, text, options)` 和 `createSession` 不匹配；`facet task` 读的是 Tide 台账；没有 `facet work` 命令族，没有把 ACP 会话接入 work route，也没有过期 `working` 任务的恢复。
- **benchmark**：frontier = Temporal / Inngest / GitHub Actions 的持久化工作流与调度器（声明式任务、单时钟租约、运行账本、失败可观察）；以及 ACP（Agent Client Protocol）作为多 harness 统一执行接口。gap = FACET 有状态机与账本契约，但没有用户可用的本地 CLI/守护进程，也不能真正把任务交给 ACP harness 执行；Tide 因此自己养了一套调度基础设施。lead_criterion = 在临时 `FACET_ROOT` 下，`facet work declare` 一条 `requires.kinds: ["harness"]` 的卡片，经 `facet work run-now` / `tick --once` 实际驱动一个 ACP stdio agent 完成回合，`run`/`ledger` 记录 `committed` 与 agent 输出；无可用 harness 时诚实 `not_executed/no_executor`，不伪造成功。
- **为什么现在**：Tide 巡检仍依赖豆包客户端定时器；用户已拍板把任务执行层作为 FACET 核心能力做完善，并让 Tide 改用 FACET。本 change 是把已有 work route 产品化的第一块垂直切片，后续 `tide-uses-facet-work` 才能把 Tide 巡检迁入 FACET。
- **非目标**：不重写 work route 状态机；不新建第二套 scheduler；不在本 change 迁移 Tide 现有 launcher/slot-worker/限额；不在本 change 实现多机调度、付费计量、PG backend 或 launchd 服务安装；不改 Tide 台账，不合并 Tide 分支。

## What Changes

1. **内核 harness 执行器走会话运行时**（`packages/facet-kernel/src/work.js`）
   - 新增 `createSessionHarnessExecutor({ openSession, name?, capabilities? })`：通过注入的 `openSession(task)` 拿到 `createSession` 风格的会话句柄，调用 `session.turn(prompt, { taskId })`，读取返回 `text`/`stopReason`/`usage`；按证据结算（`command-succeeds` 走 `evidence.success`）；结束时始终 `session.stop()`。不再把 ACP adapter 误当 `turn(prompt)` 形状。
   - 新增过期 `working` 恢复：`tick(now)` 开始处扫描本空间 `state=working` 且 `leaseExpiresAt <= now` 的任务，视为 `worker_lost`，用 `settleWithEvidence` 记失败证据并结算（周期任务重新挂下一未来窗口，一次性任务落 `predicate_failed`）；不得让任务永久停在 `working`，也不得静默改判成功。
2. **`facet work` 命令族与 ACP 会话接线**（`facet/cli/work-commands.mjs`、`facet/cli/facet.js`）
   - `facet work declare|list|show|ledger|pause|resume|run-now|cancel|tick|up`，复用 `@finddatatethechnology/facet-kernel` 的 `createWorkEngine` 与 `createWorkStore`，默认根 `FACET_ROOT || ~/.facet`、work 目录 `work/`、space 默认 `local`（与既有 kernel driver 同库同空间，避免第二个时钟）。
   - `facet work` 在 `facet.js` 的 `isMain` 里用与 `facet task` / `metrics` 相同的早期拦截，不污染既有 `parseArgs`；导出并复用 `openAcpSession` 与 `claudeAcpCredential`（或等价 helper），经 `createSession` + `AcpHarnessAdapter` 提供真实 ACP harness executor；支持 `FACET_WORK_ACP_SPEC`（JSON `{command,args,cwd?,env?}`，供测试/自定义 ACP agent）与 `--harness` / 卡片 `input.harness` 选择 harness。
   - `up` 是常驻 tick 循环（setInterval，单进程不堆叠），每轮调用 `engine.tick(Date.now())`；`tick --once` 供外部 cron/巡检单次调用，遵守同一 tick lease。
3. **验收测试与文档产物**
   - `test/facet-work-session-executor.test.mjs`：会话执行器成功/失败/无执行器/过期恢复。
   - `facet/cli/work-commands.test.mjs`：临时 root 下 CLI 全命令族、真实 ACP stdio 夹具端到端（`committed` + ledger 输出）、无 harness 诚实降级、双 tick/tick lease 互斥、重启后状态持久。

## Capabilities

### New Capabilities

- `facet-work-runtime`: FACET 本地任务执行面——`facet work` 命令族的创建/查询/暂停/恢复/重跑/取消/查账/单次 tick/常驻 up，以及经 ACP harness 的真实执行与本地账本。

### Modified Capabilities

- `facet-work-route`: 补两条内核契约——harness 执行器复用会话运行时（`session.turn` + stopReason/证据结算）；过期 `working` 租约在后续 tick 恢复，不得永久粘住。

## 判据

- **会话执行器真走 ACP 协议**：测试用 `scripts/lib/dsh-contracts/fake-acp-agent.mjs` 作为独立进程（经 `AcpHarnessAdapter` + `createSession`），`facet work run-now` 后任务 `committed`，ledger 记录 `executor=harness` 且 output 含 `fake acp ok`；不是只测 mocked function。
- **无 harness 诚实降级**：没有可用 harness / 未配置 ACP agent 时，任务进入 `not_executed` 且 `stateReason=no_executor`（或明确宿主错误），不得出现假 `committed`。
- **过期租约不粘死**：手工构造 `state=working`、`leaseExpiresAt` 已过期的周期任务，调用一次 `tick(now)` 后不再停在 `working`：本窗口记失败证据、`nextAt` 指向下一未来窗口。
- **单时钟互斥**：同 root/space 并发两次 tick，只有一个获得 tick lease，另一个返回 `BUSY`；同一窗口不重复执行。
- **负向对照**：`stopReason:"cancelled"` 或 `openSession` 抛错必须落 `predicate_failed`（不是 `committed`）；`openspec validate facet-work-runtime --strict` 与 `node --test ...` 均 exit 0。

## Impact

- 新增：`facet/cli/work-commands.mjs`、`facet/cli/work-commands.test.mjs`、`test/facet-work-session-executor.test.mjs`（以及可能的 `facet/cli/work-*-test` 辅助夹具）。
- 修改：`packages/facet-kernel/src/work.js`、`packages/facet-kernel/src/index.js`、`facet/cli/facet.js`、`openspec/specs/facet-work-route/spec.md`、`product-blueprints/facet-core.yaml`（新增 `us-facet-work-runtime`）。
- 依赖：不新增外部 npm 依赖；复用已有 `agent-runner/harness/acp.js`、`agent-runner/harness/registry.js`、`server/acp-local-harnesses.js`、`facet/cli/harness-config.mjs`。
- 迁移路径：本 change 只建立 FACET 侧执行面；`tide-uses-facet-work` 再把 Tide planner 的巡检任务声明为 FACET work card、经 `facet work` 派发，验证后再删 Tide 自建 launcher/slot-worker 重复部分。