## Why

壹座今天有三条「要人回话」的车道，但没有「卡类型」这个抽象：`ask_user_question` 只能问选项 + 自由文本，且**绑死在 dsh 的 userQuestions seam 上**——ACP 适配器显式报 `asks:false`（`agent-runner/harness/acp.js:111`），claude-code 上 agent 一个问题都问不出来；它的 pending 只存在进程内（`server/dsh-events.js` 的 `pendingQuestionBySession`），换实例、重启、跨端都看不见。`propose_action` 与 `fleet escalate` 都是 harness 中立且持久的，但一个只服务「要执行的动作」、字段只有 `url[]/text/boolean`，另一个只服务「超出岗位权限的决策」。

结果是同一件事——让人填一张表或确认一次信息——在 harness 与面之间越走越窄：web 有卡、小程序有卡、bot 退化成编号文本、A2A 上根本没人答只能干等到回合超时。而岗位又没有配置位说「这个岗位可以问哪类卡、多久没人答就怎么办」。

## What Changes

- 新增平台原语 `request_input`：一次普通 MCP 工具调用 + 一行 `input_requests` 持久记录。**挂起点是平台进程内的一个 Promise，不在 harness 里**——dsh / claude-code / codex / 任何能调 MCP 的运行时都只是收到一个工具结果，无需知道卡片存在。
- 卡片 schema 第一次成型：`type`（form / confirm / choice）+ `fields[].kind`（text / multiline / number / date / enum / boolean / file）+ `actions` + `onUnattended` + `ttlSec`。
- 无人应答策略成为协议的一部分：`wait` / `default` / `abort` / `escalate`。A2A 与 cron 不再把一个回合挂死在一张没人看的卡上。
- 五面（web 聊天 / 小程序 / bot / A2A / cron）读同一行、各自渲染，first-answer-wins；断连与换实例按行水合，不靠进程内状态。
- 团队与岗位新增输入策略配置维度：`allowedTypes` / `perTurnQuota` / `timeoutSec` / `onUnattended` / `answerableBy`，两层继承，**unset = 继承 = 与今天字节一致**。
- **不改**：action-gate 的 `risk→tier`、审计台账、`userFilledArgs` 语义；fleet 拍板队列的委托与送达链；dsh 的 `userQuestions` 桥（继续服务回合内即时问询，体验更好）。

## Capabilities

### New Capabilities

- `input-request-cards`: 平台的输入请求原语——工具契约、卡片 schema 与字段类型、`input_requests` 生命周期与 first-answer-wins、无人应答策略、多面渲染与降级、断连/换实例水合、答案回灌方式。

### Modified Capabilities

- `agent-fleet-core`: 新增舰队级与岗位级 `input_policy` 配置维度及其继承/解析语义；不配即继承、与既有 nullable 列（model / effort / context_budget / carrier）同一惯例。既有岗位身份、节奏、拍板、委托语义零变更。

## Impact

- **server**：新增 `server/input-requests.js`（表、状态机、TTL 守卫、答案落库）、`server/routes/input-requests.js`（列表/应答/取消/收件箱）、`server/input-request-mcp.js`（loopback MCP 工具，照 `server/actions-mcp.js` 先例）；`server/routes/fleets-db.js` 增 `input_policy` 列与解析函数；`server/routes/fleets.js` 在成员视图里带策略摘要。
- **web**：新增 `web/src/components/InputRequestCard.tsx`（form / confirm / choice 三型 + 字段渲染器）；`web/src/components/ToolBlock.tsx` 增 `__request_input` 路由；`/fleets` 待办区新增「待填表」收件箱（与「待拍板」并列，复用同一计数位）。
- **miniapp**：新增同构 `InputRequestCard`，读同一行。
- **packages/core**：`ws.ts` 增 `input_request` 事件与 `pendingInputRequests` 切片；`chat-store.ts` 处理该事件与水合。
- **bot**：复用既有编号文本降级通道（下一条入站消息拦截为答案），机制不改，只增加字段型卡片的文本化模板。
- **团队面**：`fleet_members.input_policy` / `fleets.input_policy`（JSON，可空），解析链 fleet → member → 默认。
- **测试**：新增 `scripts/test-input-request-host.mjs`（工具挂起/应答/TTL 矩阵）、`scripts/test-input-request-unattended.mjs`（四策略 × 面）、`scripts/test-fleet-input-policy.mjs`（两层继承）；既有 `test-user-questions-host.mjs`、action-gate、fleet 套件零扰动。
- **兼容性**：不新增要求每台机器单独配置的东西（策略在库、默认继承）；不引入进程内共享状态（多实例各自从行水合）；不改变任何既有工具面与错误码。
