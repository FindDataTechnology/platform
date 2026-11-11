## Context

See `proposal.md - Why`. 三条既有车道的实读坐标：

- `ask_user_question`：`dsh-profile-template/platform-user-questions-bridge.js` 以子类化 SDK server 注册 `ctx.userQuestions` provider；pending 存 `server/dsh-events.js` 的 `pendingQuestionBySession`（进程内 Map），广播为 `agent_question`；`agent-runner/harness/acp.js:111` 明确 `asks:false`。
- `propose_action`：`server/actions-mcp.js`（stdio shim）→ loopback `POST /api/actions/propose` → `action_requests` 行；`server/routes/actions.js` 管 approve/reject；卡片 `web/src/components/ActionCard.tsx`，路由在 `web/src/components/ToolBlock.tsx`。
- `fleet escalate`：`server/fleet-mcp.js` → `decision_items` 行 → `server/routes/fleets.js` 的拍板队列与「送达注入新回合」。

三个约束决定了本设计：

1. **MCP 挂载形态两套。** dsh 走 stdio（`server/*-mcp.js` 模式，`DSH_SESSION_ID` + 每用户 profile 注入 env）；ACP 走 `session/new` 的 `mcpServers` **http 分支**，且那里今天只从 registry 解析（`agent-runner/compose-acp.js:112` `acpMcpServers`）。
2. **`actions` 卫星被明确判为 session 级不可共享**（`server/mcp-satellite-host.js` 头部注释）：会话身份必须跟着进程，不能靠 cell 级共享端点。输入请求同属这一类。
3. **既有 ask 的 pending 是内存态**，因此任何「换实例还能看到」的要求都必须落到行上，不能复用 `pendingQuestionBySession`。

## Goals / Non-Goals

**Goals:**

- 一个实现、两种挂载（stdio / streamable-http），让 dsh 与 ACP 系 harness 拿到同一份工具契约。
- 请求状态只以行为真源；进程内只保留「谁在等这个 HTTP 连接」。
- 面与 harness 都不需要新增协议分支：web/小程序/bot 各自把同一行渲染成卡或编号文本。
- 团队/岗位策略可继承、默认等于今天。

**Non-Goals:**

- 不替换 `ask_user_question`，不改 `userQuestions` 桥；dsh 上的即时问询继续走它。
- 不合并 action-gate 与拍板队列的表、状态机与审计语义。
- 不做跨 cell 的请求调度（请求归属一个会话，就归属承载它的那个 runtime）。
- 不引入新的前端路由族；收件箱挂在既有团队面内。

## Decisions

### D1 · 工具挂起用 loopback 长轮询，不用共享 Promise

工具进程（stdio shim）向平台 `POST /api/input-requests` 提交卡片，随后对该请求发一条**长轮询** `GET /api/input-requests/:id/wait`，平台侧在应答/TTL/取消时返回。选择理由：stdio shim 是独立进程，跨进程只能靠 HTTP；长轮询让「挂起」落在平台进程的 `Promise` 上，harness 只看到工具调用没返回。

备选与取舍：

- **SSE 推送**：可加 keepalive，但 shim 侧要自己解析流、还要处理断流重连，复杂度换不来收益——请求生命周期本来就是「一次等待一次结果」。保留为 D1 的降级路径：若中间代理有 60s 硬超时，长轮询改为 45s 轮次 + `nextLongPollAfter` 续等。
- **复用 dsh 的 `userQuestions` seam**：只对 dsh 有效，正是要被解决的问题。
- **把答案写进程内存再由 tool 轮询**：多实例下请求可能落在另一实例，内存不可见。

### D2 · 双挂载、同一 handler

- dsh：`server/input-request-mcp.js` stdio shim，照 `actions-mcp.js` 的 env 纪律（`INPUT_REQUEST_SESSION_ID` 优先 `DSH_SESSION_ID`，`INPUT_REQUEST_OWNER_EMAIL` 由 per-user profile 注入）。
- ACP：`server.js` 挂 `/api/mcp/input-request/mcp`（`StreamableHTTPServerTransport`，无状态、一次请求一个 transport，照 `library-mcp.js` 的 precedent），身份由 runner 令牌 + `X-Input-Request-Session` 解析；`agent-runner/manager.js` 在 `acpMcpServers(...)` 结果后追加这一行（它是平台自有 server，不经 registry）。

备选：把工具注册进 registry 当虚拟服务器——否决，理由是该工具的答案必须回到**本 cell 的会话**，经 registry 绕一圈会引入跨实例路由与凭据面。

### D3 · 表结构与状态机

```
input_requests(
  id TEXT PK,
  owner_email TEXT NOT NULL,
  session_id TEXT,              -- 归属会话（回合内等待）
  fleet_id TEXT, member_id TEXT, -- 团队/岗位归属，用于策略与收件箱
  card TEXT NOT NULL,            -- 卡片声明 JSON（type/title/detail/fields/actions）
  policy TEXT NOT NULL,          -- {onUnattended, ttlSec, defaultValues, answerableBy}
  state TEXT NOT NULL,           -- pending|answered|cancelled|expired|escalated
  answer TEXT,                   -- 答案 JSON
  answered_by TEXT, answered_at INTEGER,
  expires_at INTEGER NOT NULL,
  escalated_decision_id TEXT,    -- escalate 时指向 decision_items
  created_at INTEGER NOT NULL
)
```

状态迁移单向：`pending → {answered, cancelled, expired, escalated}`，终态不可变。并发应答用一条 `UPDATE ... WHERE id=? AND state='pending'` 的受影响行数判定 first-wins——不需要分布式锁，SQLite 的单写者语义足够。

### D4 · 卡片类型与校验在服务端

`type ∈ {form, confirm, choice}`；`fields[].kind ∈ {text, multiline, number, date, enum, boolean, file}`。校验分两处：**提卡时**（未知类型/`enum` 无选项/`file` 无上限 → 结构化拒绝，不落行），**提交时**（必填、枚举取值、数字可解析 → 逐项字段错误，行保持 pending）。`confirm` 与 `choice` 在 schema 上是 `form` 的语法糖：`confirm` = 单个 `boolean` 必填 + 两个 action；`choice` = 单个 `enum` 必填。这样渲染器只需实现一套字段渲染。

### D5 · 无人应答策略与升级

策略取值 `wait | default | abort | escalate`，缺省由团队策略给，再缺省为 `escalate`（A2A/cron 的常见情形是有下游调用方在等，静默 abort 会让它拿到空答复）。

- `default` 要求卡片在提卡时声明默认值，否则提卡被拒（不允许一个「取默认」的策略却没有默认值）。
- `escalate` 复用拍板队列：写一条 `decision_items`（`category` 沿用既有枚举，新增来源标记 `source=input_request`），把 `escalated_decision_id` 回填，行转 `escalated`。拍板裁定后由既有送达链注入会话，答案形状与普通答案一致。

### D6 · 回灌与「回合已结束」的处理

工具调用等待的回合仍在时，答案直接作为 tool result 返回（D1 的长轮询返回）。回合已结束（A2A 回合超时、用户提前取消、后台请求）时，以一条**系统消息注入新回合**，照 `routes/fleets.js:3059` 拍板送达的既有做法（`sessionTitle: 输入已补 · <岗位>`），并带上请求标识。两条路的答案 JSON 同形。

### D7 · 面渲染与降级

web 与小程序各实现一个 `InputRequestCard`，按 `card.fields[].kind` 渲染；bot 复用既有编号文本通道，把 `fields` 摊成编号问题。`file` 类型在 bot 上退化为「请直接发送文件」，收到附件后绑定为该字段答案。**所有面读同一行、POST 同一应答端点**，没有任何面持有自己的状态副本。

### D8 · 团队策略的解析链

`fleets.input_policy` / `fleet_members.input_policy`（JSON，可空）。解析顺序 member → fleet → 系统默认，逐字段合并（不是整份覆盖）。每回合配额由 turn 上下文计数，计数不落库（与今天的 `perTurn` 类配额一致）。

## Risks / Trade-offs

- [长轮询被代理/网关按 60s 掐断，工具收到空返回] → shim 侧把「无结果且未到期」当作续等，最多续到 `expires_at`；平台侧同时提供 `GET /:id` 供 shim 断线后重读状态，避免把「连接断了」误判成「没人答」。
- [ACP 的 http 挂载身份解析错人] → 令牌主体 + 会话头双校验，任一缺失即拒绝并在日志点名；不允许以「无 owner」的请求落行（否则 owner-only 应答永远匹配不上，`propose_action` 曾栽过这个坑）。
- [escalate 让拍板队列涨量] → 拍板计数已按舰队聚合，输入来源单列一个计数位；策略层可把 cron 类岗位默认设 `abort`。
- [多实例下同一请求被两端同时作答] → 单条条件 UPDATE 的受影响行数判定，后到者得到 `already_answered`。
- [卡片成为新的提示注入面] → 卡片声明只接受封闭的字段类型与纯文本 label/description；答案回灌不进系统提示，只作为工具结果，且 `file` 字段只存引用不存内容。
- [策略默认值改变既有行为] → 两层皆空时全部走系统默认，且系统默认与今天 `ask` 的 10 分钟等待/自动取消对齐；`request_input` 是新工具，不接管任何既有工具名。

## Migration Plan

1. 建表（`CREATE TABLE IF NOT EXISTS`，幂等），`input_policy` 两列以 `try/catch ALTER` 加，可空——与 `model`/`effort`/`carrier` 同一惯例。
2. 先只上 dsh stdio 挂载与 web 卡面；此阶段 ACP 无工具（能力检测为缺省，不报错）。
3. 上 ACP http 挂载，`agent-runner` 追加 http 行；ACP 侧无需改 harness adapter，`asks` 能力键不变。
4. 回滚：删除工具行即回到今天；表中残留的 pending 行在 TTL 后自然过期，不阻断任何既有路径。`input_policy` 置空即恢复继承。

## Open Questions

- `file` 字段的存储落点（资源库 vs 会话附件）留给实现阶段按既有 `file-persistence` 能力定，不影响本设计的契约形状。
- **ACP 侧的 owner 来源**（实现时发现，2026-11-11）：`agent-runner` 的 descriptor 今天不带部署者邮箱，registry 也不下发。因此 http 挂载的 `x-input-request-owner` 只能由部署环境点名（`INPUT_REQUEST_OWNER_EMAIL`），缺省即不挂该工具。要让 runner-carried 的 ACP agent 自动拿到 owner，需要 registry descriptor 增一个 `deployer_email` 字段——那是另一条变更，不影响本能力的单元格路径（dsh 的 owner 由 per-user profile 注入，已闭环）。
