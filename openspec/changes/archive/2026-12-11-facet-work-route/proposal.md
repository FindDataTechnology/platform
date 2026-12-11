# Proposal

## Why

谦面必须能运行在没有壹座的机器上，壹座只是它兼容的 AI harness 之一。但今天内核只有四条路由（harness / 能力 / 记忆 / 经济），且 `paas/packages/facet-kernel/src/harness.js` 明确写着「the host owns composition, scheduling and metering」——调度被判给了宿主；`task-contract` 声称任务信封可搬运，却把判定权留在 `paas:task-flow`；任务与定时任务的词汇、状态和执行散落在壹座、萬星、抓取 GitOps 三处，各写一份。结果是「底座归谦面」只到定位文档层，工作与排期仍是宿主私有。

## What Changes

- 内核新增第五路由 `work`：任务信封、封闭状态机、节奏（cadence）声明、分派匹配、租约与结算/证据语义；引擎为纯状态机，时钟由 `tick(now)` 注入。
- 内核包新增 `work` 导出与本地运行时入口（`facet-kernel up` 仅作为驱动器驱动 tick）；import 保持无副作用、零运行时依赖。
- **BREAKING** 权威倒置：任务信封与完成判定的权威移到 work 路由；`paas:task-flow` 降为该语义在壹座的实现，其看板只是读面。
- 调度归内核：同一调度空间只允许一个 tick 源；宿主只提供执行器（harness 适配器或 tool 执行器）。无执行器时任务以 `not_executed` 加原因结束，不静默、不空转。
- 迁移存量：壹座 cell 内 `jobs.json` 的任务导入内核 work 引擎，`cron.js` 改为消费内核引擎（或作为显式注入的 tick 源）；萬星 cadence 物化与抓取 CronJob 保留为触发源/执行器，但任务语义改为引用 work 路由，不再各自定义。
- 不开新的任务词汇：复用 `agent-run-ledger` 的八态、`work-claim-lease` 的工作台键、`worker-leasing` 的租约、`host-capability-placement` 的分派匹配、`task-contract` 的信封形状、`unified-call-ledger` 的账。

## Capabilities

### New Capabilities

- `facet-work-route`: 谦面执行底座的第五路由——宿主无关的任务与节奏契约：任务信封与封闭状态机、节奏声明与单时钟、分派与租约、结算与证据求值、无执行器时的诚实降级。

### Modified Capabilities

- `task-contract`: 信封与判定的权威由 `paas:task-flow` 倒置到 work 路由；卡片新增排期关系与「实现而非权威」的宿主映射，且仍不产生第二条任务记录。
- `substrate-kernel`: 四路由扩为五路由（新增 work）；把「调度与计量归宿主」改为「调度归内核、宿主提供执行器」；补无宿主时的排期可声明与执行降级。
- `substrate-kernel-package`: 导出面与本地运行时入口扩为五路由；内核包含本地调度引擎而多机调度仍属收费面；参考验收链补「无壹座机器上到点触发一条 tool 任务」。
- `kernel-host-consumption`: 唯一实现归属与消费形态台账由四路由扩为五路由，把 work 路由的权威实现纳入可机检的声明。

## Impact

- 代码：`paas/packages/facet-kernel`（新增 `src/work.js`、`bin/` 本地运行时入口、`index.js` 导出）、`paas/cron.js` 与 `paas/server/routes/cron.js`、`paas/server/cron-mcp.js`、`paas/server/routes/flows.js` 与 task-flow 看板、`paas/lib/rhythm.js`。
- 契约与台账：`paas/CONTEXT.md` 的任务/工作节奏词条指回 work 路由；`fd-infra-deploy/tools/execution-module-attribution.json` 把 `lib/rhythm.js` 从 `undecided` 归入 `kernel`；`task-flow` 在其自有 openspec 根内补「实现而非权威」范围声明（跨仓，不在本变更内改）。
- 消费方：萬星 `fleet-cadence-materialization`、`industry-crawl-gitops` 的排期产物、外部 harness 适配器（Claude Code 等）。
- 宿主侧收敛（任务记录/排期时钟/流转面判据）由 `paas` 仓 change `adopt-facet-work-route` 承接；本变更只管内核与跨仓契约。
- 验收：一台屏蔽壹座的机器上装公开包、声明 cadence、到点跑一条 tool 任务、落账可读、可暂停恢复；挂上壹座后无双触发。
