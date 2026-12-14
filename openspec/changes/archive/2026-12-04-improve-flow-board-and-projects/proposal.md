# Proposal

## Why

流转面（`/flows`）把「凭什么算干完」做得比参照物都硬——判据求值、三种裁定可分辨、读失败不画成空板——但它在真实使用路径上有三个自相矛盾的地方，加上两个结构性缺口，使它今天只能算「一个能跑的看板」而不是「项目的工作面」：

- **判据层在 UI 路径上永远触发不到**：`web/src/lib/flow-board.ts::buildFlowDeclaration` 把每个站点的 `acceptance` 硬编码为 `[]`，而 `evaluateAcceptance` 对空判据返回 `no-criteria`（要求人签，**不是**通过）。`PUT /api/flows/:flowId` 有端点但 UI 只用于新建、没有编辑面。于是**凡是从界面建出来的流程，每一站都是无判据**，签收永远只能靠 `override`。这是 `criterion-must-fire-on-real-data` 的典型形态：规则写好了，但经手人走的那条路永远求值不到它。
- **agent 站不上这张桌子**：`grep flow_ server/*mcp*.js` 为零。参照物里 Hermes Kanban 的核心正是「同一份真相、两个前门」——人走 CLI/仪表盘，模型走 `kanban_*` 工具；Plane 把 agent 当成员 assign/@mention。我们只有一个 HTTP 面，agent 只能靠猜。
- **卡片不可扫、不可回溯**：`FlowCard` 只有 prompt/state/flow/blockedBy/cost_*，没有优先级/标签/截止/负责人；卡详情只渲染 transcript，而 `record.history[]`（每轮尝试）与 `task_flow_reassignments`（换防史）都在、UI 一个都不读。Plane 的五种布局共一份数据、Hermes 的 `runs` 一尝试一行，正是为这两件事。
- **项目只是一个分组名**：`projectId` 被会话/文档集合/cron 任务引用，引擎对 `flow` 与 `projectId` 都是原样透传，**但流转卡片创建时不写 `projectId`**；项目也没有自己的概览面，只在侧栏当一个标签。Plane 里 Project 是切一切：所有视图都可按它筛，并有自动 rollup。

## What Changes

- **修判据空转**：建构流程/站点的表单能声明验收判据（复用 `CARD_ASSERTION_KINDS` 闭集），并在 `PUT /api/flows/:flowId` 上提供编辑面；UI 不得再把 `acceptance` 写成恒空。无判据仍是合法状态，但它必须是**人选的**，不是默认掉进去的。
- **agent 工具面（分权）**：新增 `server/flow-mcp.js`，全部动词落回既有四动词与既有读面，不新造状态机：
  - 可读：`flow_list`、`card_show`（含尝试史与评论）、`card_list`（按流程/站点/状态/归属筛）。
  - 可写：`card_create`（建卡，**不启跑**，与既有「建卡不启跑」一致）、`card_comment`（记录，不改列）、`card_return`（只能退**自己名下**的卡，必须带理由）。
  - **不可写**：`dispatch` 与 `accept` 仍只属于人。这是 Approval gate，不是权限懒得做——「派它跑」和「认定它合格」是两个不同性质的裁定。
- **卡片可扫**：新增 `card` 透传块（`priority` / `labels` / `dueAt` / `assignee`），引擎只存不解释（与 `projectId`、`flow` 同一纪律）；流转面加一个 **List 视图**与「筛选 / 搜索 / 仅我的」四个纯前端能力，Board 视图不变。
- **卡片可回溯**：卡详情增加「尝试史」（读 `record.history[]` 与 `task_flow_reassignments`）与「评论」两段；两者都是只读投影 + 一个 append 动作。
- **卡片带上项目**：建卡写入 `projectId`（缺省 = 默认项目桶，与 cron 任务同一语义）；板面可按项目筛。
- **项目有概览**：`GET /api/projects/:id/overview` 返回计数（会话/文档集合/任务/卡片）+ 最近活动 + 在途与待签收数，只调既有读路径。
- **拖拽手势补实**：规格早已要求「拖拽只是手势」，代码里没有任何 draggable/onDrop。本次实现落点映射：拖到「待安排」= 退卡、拖到「执行中」= 派单，其余列不接受落点。

## Capabilities

### New Capabilities

（无。本变更不引入新的能力域。）

### Modified Capabilities

- `task-flow-board`：新增/修改——站点判据必须可被声明（界面路径不得写成恒空）；同一批动词的第二前门（agent 工具面）与它的分权边界；评论与尝试史是**记录**不是流转动词；卡片可扫属性作为透传块 + List 视图与筛选；卡片带项目归属；拖拽落点映射。
- `project-container`：新增——卡片（任务）可携带项目归属且默认项目是读时兜底；项目概览读面。

## Impact

- **代码**：`web/src/lib/flow-board.ts`（`buildFlowDeclaration` 去掉恒空判据）、`web/src/pages/FlowBoardPage.tsx`（判据编辑器、List 视图、筛选、拖拽、尝试史、评论）、`server/flow-mcp.js`（新）、`server/routes/flows.js`（建卡写 `projectId`、`card` 透传块、评论端点、概览端点）、`server/routes/misc.js`（`GET /api/projects/:id/overview`）、`server/flow-comments-db.js`（新，一张 append-only 表）、`platform.bundle.json`（注册 `flow` MCP server）。
- **数据**：新增一张评论表（append-only）；`projects` 表不动；任务记录新增可选 `card` 透传块（旧记录为 null，读面按缺省处理）。无破坏性迁移。
- **规格**：`task-flow-board`、`project-container` 两份 delta；`task-flow`（声明与求值）与 `task-engine` 不动——判据词表、求值实现、执行态语义全部复用。
- **非目标**：不做 Cycles/时间盒、不做工作项类型体系（work item types + 自定义属性）、不做 Intake 队列、不做 Initiative/Epic 层级、不改任何既有状态机、不新建第二个待办入口。这些在 Plane 里各有其位，但与我们已有的 fleet cockpit（组织级汇总）与 `/inbox`（跨车道待办）重叠，叠上去只会变成第三份真相。
