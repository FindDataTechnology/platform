# Design

## Context

见 `proposal.md`。壹座的现状：`task-engine.js` 拥有任务记录、串行队列、会话绑定与重启修复；`cron.js` 用 `node-schedule` + `cron-parser` 拥有触发、补跑、上限；`jobs.json` 是唯一存储；`cron_*` WS、`/api/cron` REST 与 cell 内 MCP 子是三个入口；`fleet-reconcile` 把岗位 cadence 物化成同源作业。根仓 change 已定 work 路由的五条语义（闭集状态、三种节奏形式、tick 注入、租约、证据判定）。

## Goals / Non-Goals

**Goals:**

- 壹座只作为谦面兼容 harness：任务真相与排期时钟在 work 路由，壹座保留执行槽、会话与读面。
- 三个入口的对外形状不变（WS `cron_*`、REST `/api/cron`、MCP 调度工具）。
- 补跑、上限、时区、间隔规则的行为与切换前逐条对齐。

**Non-Goals:**

- 不在本变更实现内核包（由根仓 `facet-work-route` tasks 1–7 承担）。
- 不改任务中心/流转面的视觉与五档语义（只改状态来源与标签映射）。
- 不做多机调度、跨机租约编排。
- 不重写舰队回合执行器（子进程对话轮换、模型车道熔断等留在宿主）。

## Decisions

### D1 内核引擎嵌入 cell，由单一 driver 推进

**选择**：cell 启动时创建 work 引擎（用户根 store），由 cell 内 driver 以 `FACET_WORK_TICK_MS`（默认 30s）调用 `tick(now)`；`PLATFORM_CRON_CATCHUP` 转成声明的补跑策略参数。旧 `node-schedule` 句柄移除。

**理由**：天只有一个时钟；driver 在 cell 进程内可直接触达 `runTurn` 执行器。**备选**：继续用 `node-schedule` 当时钟、内核只存状态——被否（双时钟）。

### D2 任务记录迁入内核，宿主只留执行绑定

**选择**：`jobs.json` 一次性导入内核 store；cell 内新建 `bindings` 表以 taskId 为键保存 preset、专属会话、集群字段、承载位；不保存 status / next_run。

**理由**：执行绑定的生命周期跟 cell 走，任务状态跟用户根走；两表分离避免第二份状态。**备选**：扩展现有 jobs 记录字段——被否（状态会分叉）。

### D3 状态映射与读面标签分层

**选择**：执行态 → 任务态映射表落代码常量；读面在映射表上再映射回用户熟悉的标签（queued/running/completed/expired/interrupted）。`expired` 一次性任务写 `not_executed + expired`；达到上限写 `committed`（读作 completed）。

**理由**：闭集是契约，旧词是体验；两层分开才能既守契约又不破坏 UI。**备选**：统一换词——被否（存量 UI 与文档大范围漂移）。

### D4 三个入口收口到同一内核 API

**选择**：WS `cron_*`、REST `/api/cron`、MCP 子（继续走 REST bridge）全部改为调用内核 work API；`cron-mcp.js` 不再写 `jobs.json`。

**理由**：入口是壳，不能各自持有写入链。**备选**：MCP 子直连 cell 父进程引擎——被否（进程边界与既有并发写链冲突）。

### D5 舰队 cadence 改为写节奏声明

**选择**：`fleet-reconcile` 对每个岗位写一条内核节奏声明，保留「一岗一条」去重判据；旧的物化作业行导入后归档，不再生成第二条任务。

**理由**：现有破口（多行同源任务）在导入后由内核唯一声明消除。**备选**：保留物化作业并只标记来源——被否（仍是第二条任务）。

### D6 切换与回滚按 cell 灰度

**选择**：冻结旧写入 → 快照 `jobs.json` → 幂等导入（键 = job id + createdAt）→ 启动内核 driver → 对账触发记录；回滚 = 停 driver、恢复快照、重启旧引擎。切换清单要求任何时刻只有一个 tick 源。

**理由**：迁移期最大的风险是双触发；可回滚比优雅迁移重要。**备选**：一次性全量切换——被否。

### D7 兼容边界先对齐再删旧码

**选择**：相对延迟在接受时解析成绝对时刻；间隔规则原样声明（不折算 cron）；时区校验留在写面；补跑容差按现有纪律声明（2×周期、6 小时下限）。旧 `cron-parser` 的表达式支持面与内核最小解析器先做对拍，差异逐条转写。

**理由**：行为对齐是切换前提，不是切换后的修补。**备选**：先切换再补差异——被否（会静默丢作业）。

## Risks / Trade-offs

- [迁移期双触发] → tick 租约 + 每 cell 清单 + 「同一 slot 只一行触发」探针判红。
- [状态映射丢语义] → 映射表进常量；导入 dry-run 输出无归宿记录，不静默归并。
- [补跑行为不一致] → 用存量补跑用例（2×周期/6h 下限/关闭开关）逐条对拍；舰队 make-up 仍由宿主执行器处理，接口只给容差与标记。
- [驱动启动早于 runtime ready] → driver 等 `initTaskEngine` 完成后再起；冷启动窗口沿用 `awaitRuntimeReadyForJob`。
- [cell 重启时 running 回合] → 启动时把 running 执行标 `abandoned`（读作 interrupted），不自动重跑，与现状一致。
- [MCP 子写路径竞争] → 子只经 REST bridge 调内核 API，禁止直接写 store。
- [UI 标签与闭集错位] → 标签映射单点实现，读面测试覆盖六种映射。

## Migration Plan

1. 导入器与 dry-run（不改运行）：全量列出无归宿记录与需转写的表达式。
2. 单 cell 试点：冻结旧写入 → 导入 → driver 接管 → 观察一周触发与补跑对账。
3. 灰度其余 cell；每 cell 复用同一清单。
4. 舰队 cadence 切换为声明；旧物化作业归档。
5. 全量后移除 `node-schedule` 调度路径与 `jobs.json` 写链；`task-engine` 保留执行器与会话职责。
