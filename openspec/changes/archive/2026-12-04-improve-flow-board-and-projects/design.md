# Design

## Context

见 `proposal.md`「Why」。设计上要接住的既有事实（读代码得到，不是推断）：

- 流转面是**纯投影**：`lib/flow-board.ts` 里 `columnOf/buildBoard/buildLanes` 是纯函数，服务端 `/api/flows/board` 只拼 `engine.listTasks() ∩ flow.flowId` + 流程声明 + 依赖 + 成本。
- 引擎对 `flow` 与 `projectId` 都是**原样透传**（`task-engine.js` 的序列化与 `insertTask`），从不解释；这正是新属性该走的路。
- 卡片的四动词全部落在 `/api/flows/*` 端点，判据词表与求值在 `server/task-flow.js`（`CARD_ASSERTION_KINDS`、`evaluateAcceptance`、`verdict.by ∈ {criteria, override}`）。
- 既有的 MCP 子进程范式有三个可直接照抄的：`delegation-mcp.js`（**loopback REST 桥**，不在子进程里读引擎）、`board-mcp.js`（**只读、身份由 per-user profile 的 env 注入**）、`input-request-mcp.js`（注入 owner，平台侧挂起）。
- `server/auth.js` 的 loopback 豁免：子进程调用回环地址 = 它是 cell 自己的孩子。

## Goals / Non-Goals

**Goals**

- 判据在「人真正走的那条路」上可被声明（修 `buildFlowDeclaration` 的恒空）。
- 给 agent 一个**不新造状态机**的前门，并让分权在**服务端**强制。
- 卡片可扫（属性 + List 视图 + 筛选）与可回溯（尝试史 + 评论），全部落在既有记录之上。
- 卡片有项目归属；项目有只读概览。

**Non-Goals（设计层再划一次）**

- 不做第二份卡片/任务存储；不引入工作项类型体系、Cycles、Intake。
- 不把评论做成对话（没有回复树、没有 @、不触发回合）。
- 不改引擎的调度与执行态语义；不动 `task-flow` 的判据词表与求值。

## Decisions

### D1 — agent 前门是 loopback REST 桥 + 薄 MCP 壳，**不是**直读引擎

新增 `server/flow-mcp.js`（stdio，仿 `delegation-mcp.js`）→ `POST/GET /api/flows/mcp/*`（loopback）→ 既有 `flows.js` 路由器。

*理由*：引擎是单写者，`saveTasks()` 的写链必须在服务进程内；子进程直接 import 引擎会与之竞争。且这样**所有语义与校验仍然只有一份**（`flows.js` 里那套）。

*被否方案*：`flow-mcp.js` 直接 import `task-engine.js`。`board-mcp.js` 是只读才敢直连（WAL 短读）；写面直连会在两个进程里各有一份 `tasks` Map。

### D2 — 权限在服务端判定，MCP 壳只传身份

MCP 子进程从 env 读 `FLOW_MCP_OWNER_EMAIL`（照抄 `BOARD_MCP_PROPOSER_EMAIL`/`INPUT_REQUEST_OWNER_EMAIL` 的注入点，`dsh-profile.js` 一处加）。桥路由把它当作**声称的** owner，与 `OWNER_OF(req, ctx)` 合并：auth-off 部署直接用声称值；auth-on 且无 cell 身份时拒绝并回结构化原因。

*理由*：如果分权写在 MCP 壳里，改一行壳就能越权。服务端拒绝才是真拒绝。env 里的 email 不是凭据形状，dsh 的 env scrub 不拦（既有三个 MCP 都是这么做的）。

*被否方案*：给 flow MCP 铸一把 token。多一套凭据生命周期，换不到更强保证——回环身份已经是「cell 自己的孩子」。

### D3 — 分权边界：agent 可建卡/评论/退自己的卡；不可派单、不可收卡

| 动作 | agent | 人 | 为什么 |
|---|---|---|---|
| `card_create` | ✅（不启跑） | ✅ | 与「建卡不启跑」同义；不产生对外后果 |
| `card_comment` | ✅ | ✅ | 记录，不是流转动词 |
| `card_return`（仅自己名下，必须带理由） | ✅ | ✅ | 退回不消灭工作，且留裁定 |
| `dispatch` | ❌ | ✅ | 启跑 = 计费 + 占用执行槽 + 可能对外发消息 |
| `accept` | ❌ | ✅ | 认定合格正是整张硬门的意义所在 |

*理由*：这是 Approval gate，不是「懒得做权限」。Hermes 让 worker `kanban_complete` 自己的卡，是因为它没有我们的判据硬门；Plane 的 approval gate 恰好只有人能过。

### D4 — 判据声明：删掉恒空，复用闭集，编辑面直接用既有 `PUT`

- `buildFlowDeclaration` 接受一个判据数组；表单从 `/api/flows/assertion-kinds`（新只读端点，返回 `CARD_ASSERTION_KINDS`）渲染选择项。**词表只有服务端一份**，前端不复制列表。
- 流程编辑面 = 同一表单的「编辑」模式，落到既有的 `PUT /api/flows/:flowId`（服务端已做 `validateFlowDeclaration` + `normalizeFlowDeclaration`）。
- 判据类型若需参数（`file-contains` 的 target/expect），表单按 kind 渲染最小字段集；字段名与校验仍由服务端负责。

*被否方案*：前端自己维护判据类型清单。两份词表必然漂移（`criterion-must-fire-on-real-data` 的近亲）。

### D5 — 卡片属性走**透传块** `card`，不进 `flow`

`task.card = { priority, labels, dueAt, assignee }`，引擎只存不解释（与 `flow`、`projectId` 同一条纪律）。

*理由*：`flow` 属于流程层（flowId/stationId/acceptance/verdict/dispatchedAt），属性属于卡片本身；混进去以后「换站点」与「改优先级」会是同一种写入。

*被否方案*：单独一张 `task_cards` 表。多一份与任务记录并行的可写事实，正是 `task-flow-board` 第一条 requirement 禁止的形态。

### D6 — 评论是**append-only 表**，不是任务记录里的数组

`flow_card_comments(task_id, author, body, at)`，`CREATE TABLE IF NOT EXISTS`，只 INSERT + 按 task_id 读（带上限与 `omitted` 计数，照抄 fleet-decision 车道的有界读法）。

*理由*：任务记录是整份重写的（`saveTasks` 序列化全量 `tasks` Map），把评论塞进记录会让每次保存都搬一遍历史；并发追加还会互相覆盖。评论还必须比执行历史活得久（Hermes 的 comment 就是 agent 间协议）。

*被否方案*：写进 `flow` 块 —— 重写丢评论、且让随卡片发出去的信封变大。

### D7 — 尝试史直接读既有记录

`GET /api/flows/cards/:id/attempts` 返回 `record.history`（每轮 `{state, success, error, time, ...}`）+ `flowDb().reassignmentsOf(taskId)`。不新增存储。

*理由*：`history` 已经由 `finishExecution` 一条一条写入；`task_flow_reassignments` 已经是换防台账。任何再投影一层都是第二份。

### D8 — List 视图是同一 `BoardModel` 的第二个渲染，筛选是客户端收窄；项目筛走服务端

- List 渲染 `buildBoard(...)` 的同一个结果，不做第二种列判定。测试钉在纯函数上（本仓无 DOM harness，`scripts/test-task-flow-board.mjs` 已经是这个姿态）。
- 属性筛选 / 搜索 / 仅我的：客户端。它们是**视图偏好**，不是事实。
- 项目筛：服务端 `GET /api/flows/board?projectId=`，与 `/api/cron?projectId=`、`/api/documents?projectId=` 完全同构（`default` = 空归属）。理由：项目归属是授权相关的读面收口点之一，客户端筛会在「已过线」之后才过滤。

*被否方案*：全部客户端筛。会与既有的「读面按归属收口」纪律产生两种收口语气。

### D9 — 项目概览是**组合读**，每项独立降级

`GET /api/projects/:id/overview` 逐个调 `db.listChatSessions`/`listCollections`/`engine.listTasks`(cron)/`flows board`，每项 `try/catch` 成 `{ok:false}` → 前端渲染「未知」。

*理由*：`unscopedNotice` 与 `queueDepth === null ? 未知 : 数值` 已经确立了「读失败 ≠ 0」的写法，概览必须沿用。

### D10 — 拖拽只有两个落点

`onDrop` 只接受 `running`（→ 调 `dispatch`）与 `backlog`（→ 调 `return`）；其余列 `onDragOver` 直接拒绝（不显示可放置高亮）。落点 → 动词的映射抽成一个纯函数 `dropVerb(column, card)` 并单测，保证「拖拽不是第五个动词」不是靠 UI 自觉。

### D11 — 新增只读端点 `GET /api/flows/assertion-kinds`

返回闭集 + 每个 kind 需要哪些参数（`{kind, requires: ["target","expect"]}`）。前端表单与 MCP `card_create` 的描述都从它取。

*理由*：这是「词表只有一份」的物理实现：连 UI 文案都从服务端来。

## Risks / Trade-offs

- **[MCP 写面扩权]** → 服务端二次判定（D2），MCP 壳不持有判定逻辑；`scripts/test-task-flow-mcp.mjs` 必须有一条「agent 直接构造 dispatch 体 → 409/403」的负例。
- **[评论无限增长]** → 读面带上限 + `omitted` 计数；写面不做删除（删除评论等于篡改台账）。真需要清理走运维脚本，不走 UI。
- **[流程编辑使卡片指向已删站点]** → 既有读法已经优雅降级（`station?.label ?? stationId`，泳道按声明顺序排，未命中落末尾）；不新增限制。这是既有行为，不是本变更引入。
- **[List 与 Board 漂移]** → 强制同一纯函数；加一条断言：对同一批卡片，两种视图的列归属逐卡相等。
- **[项目上下文缺失]** → 建卡不传 `projectId` 时落空归属（默认项目），与 cron 一致；不推断。

## Migration Plan

- 无 schema 迁移需要回填：`card` 块是任务记录 JSON 里的可选键（旧记录缺省 = null）；评论表 `CREATE TABLE IF NOT EXISTS` 在首次打开时建。
- 回滚：删掉 `flow` MCP 的 bundle 条目即断掉 agent 前门；`/api/flows/mcp/*` 路由随之无调用方；评论表可留存不读。
- 发布顺序无强制依赖：判据修复、List 视图、属性、项目归属、概览、MCP 各自独立可上。建议先上判据修复（纯 bug 级）。

## Open Questions

（无。会影响 spec / 方案 / 任务拆分的疑问都已在上面的 Decision 里定掉。）
