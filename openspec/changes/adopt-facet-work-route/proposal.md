# Proposal

## Why

根仓 change `facet-work-route` 已把「谦面第五路由 work、调度归内核、宿主只提供执行器」定成契约。壹座今天仍自带一套任务模型与调度时钟（`task-engine.js` 的 `queued/running/done/failed/interrupted`、`cron.js` 的 jobs.json 与补跑纪律），与 `task-contract` 的「信封可搬运」和「宿主不得反向定义语义」冲突；不收敛，壹座就仍是唯一能定义任务的地方，而不是谦面的一个兼容 harness。

## What Changes

- 任务真相移到 work 路由：`task-engine` 只保留执行槽、会话绑定、串行队列与重启修复；任务状态以内核闭集为准，本地执行态只做映射。**BREAKING**
- 排期推进移到 work 路由：`cron-module` 保留 `cron_*` WS/工具面与表单校验，节奏声明交给内核；重启恢复、错窗、上限由内核评估，补跑作为显式声明参数。**BREAKING**
- 流程与判据：`task-flow` 只声明站点与判据引用，判据词表与完成裁定由 work 路由求值；`run-card-bridge` 的解释方从 `task-flow` 改为 work 路由。
- 代理工具创建的是 work 路由任务：同一任务地址，不再落第二份作业记录。
- 迁移：`jobs.json` 一次性导入（幂等、保留 `sourceTag`）、单 cell 灰度切换、单时钟、回滚路径；`fleet-reconcile` 的 cadence 改为写内核节奏声明。
- 内核包本身的实现（`packages/facet-kernel` 的 work 路由、store、驱动器）按根仓 change `facet-work-route` 的 tasks 1–7 执行，本变更不重复该工作。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `task-engine`: 任务生命周期与任务记录的真相归 work 路由，引擎只保留执行与会话职责。
- `cron-module`: 排期推进与错窗/上限判定归 work 路由，本模块只保留声明面与校验。
- `task-flow`: 判据词表与完成裁定的权威改为 work 路由，流程层只声明站点与判据引用。
- `run-card-bridge`: Run Card 的语义解释方从 `task-flow` 改为 work 路由。
- `agent-scheduling-tools`: 工具创建/管理的是 work 路由任务，不落第二份作业记录。

## Impact

- 代码：`task-engine.js`、`cron.js`、`server/routes/cron.js`、`server/cron-mcp.js`、`server/task-flow.js`、`server/routes/flows.js`、`server/routes/fleets.js`、状态映射与导入器、读面状态标签。
- 依赖：壹座改为消费 `@finddatatechnology/facet-kernel` 的 work 路由；内核实现进度由根仓 change 跟踪。
- 验收：单 cell 切换后一周触发记录无重复；`openspec validate adopt-facet-work-route --strict` 通过；存量作业导入清单逐条有归宿。
