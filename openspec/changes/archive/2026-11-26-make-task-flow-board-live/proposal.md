# Proposal

## Why

`/flows`（任务流转面）在壹座里是一块**没人能到达、也不会长出卡片**的板：`packages/core/src/lib/surfaces.ts` 的 `NAV_SURFACES` 没有 `flows` 条目（`app-navigation` 把可见项钉死为十三项），而全仓只有 `FlowBoardPage.tsx` 会调用 `/api/flows/*`——它自己既没有建卡入口，也没有建流程入口。于是 `POST /api/flows/:flowId/cards` 与 `PUT /api/flows/:flowId` 两条写路由**零调用方**，板面又只显示带 `flow.flowId` 的任务，结果是：这块板自上线以来一张卡都没有过。

同时，卡片与它的对话已经**在库里被接好了、只是没有界面把它指回去**：派单时卡片自带 `sessionId = task-<id>`（`server/routes/flows.js:227`），执行时 `cron-runner.js` 把用户回合与助手回合都 `recordMessage` 进这个会话，`/chat/task-<id>` 深链也能打开（`server/ws.js:1175` 的 `switch_session` 放行）——但侧栏按 `AUTOMATED_SESSION_PREFIXES`（`db.js:1995`）把 `task-` 前缀的会话过滤掉了，板上也没有任何入口指向它。缺的不是新能力，是一根线。

还有一处**越权**：`server/routes/flows.js:136` 的 `GET /board` 直接 `engine.listTasks()` 全量返回，没有按 `flow.owner` 收口；同仓的 `owner-inbox.js:510` 已经明确写了 `if ((flow.owner ?? null) !== email) continue`。托管形态下一个 cell 里任何登录用户都能看到别人卡片的标题与 prompt。

## What Changes

- **导航入口**：`flows` 进 `NAV_SURFACES`，落在 `run` 族（智能体团队 · 机器 · **流转**）；`app-navigation` 的可见项计数由十三/十四改为十四/十五，五份 locale 补 `nav.flows`。
- **读面按归属收口**：`GET /api/flows/board` 按 `flow.owner` 过滤（admin 全见），并补一条负例测试（他人卡片不出现）。
- **实时刷新**：板面订阅 `cron_status` / `cron_fired` / `cron_completed` 事件重读，不再只在挂载时读一次。
- **卡片对话抽屉**：点卡开抽屉，读 `GET /api/chat-history/sessions/task-<id>`，把「这张卡执行时说了什么」直接摆在卡上。
- **泳道视图**：行 = 站点（`flow.stationId`），列 = 既有五态；`buildLanes()` 是纯函数，**不新增任何卡片字段**。
- **能建卡**：补「新建流程 / 建卡」对话框，把两条零调用方的写路由接上界面；未派发的卡 MUST NOT 入队。

## Capabilities

### New Capabilities

（无新增能力——本次变更全部落在既有能力的规则上。）

### Modified Capabilities

- `task-flow-board`：新增四条 requirement——**流转面必须可到达**（导航入口 + 深链）、**读面按归属收口**（他人卡片不出现在板面与计数里）、**卡片可追溯其执行对话**（卡 → 会话的只读入口）、**泳道以站点为行键**（不得用团队名/展示名当行键，不得新增卡片外的第二份状态）。
- `app-navigation`：canonical tab set 由十三项（web）/十四项（desktop）改为十四项/十五项，`flows` 归入 `run` 族，路由段与 slug 一致。

## Impact

- **代码**：`packages/core/src/lib/surfaces.ts`（注册表 + 工厂预设）、`web/src/locales/*/common.json`（五份 `nav.flows`）、`web/src/lib/flow-board.ts`（新增 `buildLanes`）、`web/src/pages/FlowBoardPage.tsx`（导航高亮、事件订阅、抽屉、泳道、建卡对话框）、`server/routes/flows.js`（board 归属过滤）。
- **测试**：`scripts/test-nav-inbox.mjs`（13/14 → 14/15）、`scripts/test-task-flow-board.mjs`（`buildLanes`）、新增 board 归属负例；e2e `layout.spec.js` 若断言导航计数需同步。
- **规格**：`openspec/specs/task-flow-board/spec.md`、`openspec/specs/app-navigation/spec.md` 各一份 delta。
- **不影响**：任务引擎的八个状态、四个写入动词、签收硬门、`owner-inbox` 的 `flow-acceptance` 车道语义均不变；本次不新增第五个动词，也不新增卡片对象。
