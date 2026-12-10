# Tasks

## 1. board-dispatch 测试契约（先行）

- [x] 1.1 新建 `facet/board-dispatch.test.mjs`：三类拒绝路径——① 无 ACP agent 零残留（台账逐字节一致 + 结构化拒绝码）；② 重复开波返回既有 waveId（wave 行数不变）；③ 坏 card 逐条上报不拖垮整批 — **verify**: 三类断言全绿；用注入夹具（ledger/git/agentProbe 桩）驱动，不依赖真进程
  - done：新增 `facet/board-dispatch.test.mjs`（6 用例）：无 agent→503 ACP_AGENT_MISSING 且 wave/task 零写入；重复开波→返回既有 waveId、wave 行数不变；坏 card→`rejected[]` 逐条原因、其余卡入账；budget 拒绝→429 BOARD_BUDGET_REFUSED 逐卡上报；card 组装契约；挂载矩阵。12/12 node --test 全绿。
- [x] 1.2 补 card 组装断言：`boardTaskId` 确定性、`fileWhitelist: ["./"]`、`runCwd` 落卡、acceptance ticks 形状 — **verify**: 组装结果与 `buildTideTaskCard` 契约逐字段一致
  - done：断言 taskId=`board-<change>`、`fileWhitelist===["./"]`、`runCwd===binding.cwd`、acceptance ticks 逐字段一致。
- [x] 1.3 如 1.1 需要，按 D4 做最小纯化抽取（只抽拒绝判定链，路由 handler 形状不变） — **verify**: 抽取后既有路由行为不变（1.1 在抽取前后都绿）
  - 未抽取：`registerBoardRoutes` 已具备 `probeAgent/cardBuilder/dispatch/ledger` 注入面，D4「最小抽取」判定为不需要——直接写路由级测试即可，路由 handler 零改动。

## 2. 读写挂载拆分

- [x] 2.1 `facet/index.js`：写面路由（wave/dispatch、assign）整体只在 local 姿势下 `app.use`；hosted 时路由不存在 — **verify**: 挂载矩阵测试——local 无登录（读写都在）、hosted 已登录（读在写不在）、hosted 匿名（写在不在、读 401）
  - done：`facet/index.js` 写面保留 `if (localPosture.localMode)`，读面 `registerTideOverviewRoutes` 独立挂载；挂载矩阵用例覆盖三态（写面 local 在 / hosted 404；读面 local 200 / hosted 匿名 401 / 登录 200）。
- [x] 2.2 读面（overview）在 hosted 的 `loginEnabled` 下挂 `requireUser` 包装 — **verify**: hosted 匿名 401 不回落 owner@local；已登录 200
  - done：`registerTideOverviewRoutes` 内部即 `resolveUser` 判权（匿名 401 不回落 owner@local，local 姿势下 resolveUser 回落 owner@local 故开放）；两宿主均挂。

## 3. 全局任务读面 `/api/tide/tasks`

- [x] 3.1 `facet/tide-overview-routes.js` 增 `GET /api/tide/tasks`：只读投影 task_ledger + gate verdict，支持 `change=`/`status=` 过滤，响应含 `sources` — **verify**: 过滤用例（change/status/组合）；台账零写入断言（请求前后 `task_events` 计数一致）
  - done：新增 `buildTideTasks` 纯投影 + handler（只读 SELECT），`change=`/`status=` 过滤，`sources:["task_ledger","task_events"]`；用例断言过滤/组合/零匹配 + task_events 请求前后计数一致。
- [x] 3.2 补 `tide-overview-routes.test.mjs` 用例覆盖新端点 — **verify**: `node --test facet/tide-overview-routes.test.mjs` 全绿
  - done：5/5 全绿。

## 4. 壹座 `/tide` 页（范式示范）

- [x] 4.1 新建 `web/src/pages/TideBoardPage.tsx`：DataTable（任务行：change/status/gate/更新时间）+ FilterBar（change/status，URL 同步）+ States（四态；未接入态含配置指引）；端点来自 env `TIDE_BOARD_URL` — **verify**: 未配置时零请求、显示「未接入」；配置后渲染真实数据；页面代码零 SQL/零文件读
  - done：facet-components DataTable+FilterBar+EmptyState/ErrorState/LoadingState；`VITE_TIDE_BOARD_URL` 未配置→EmptyState「未接入」+引导、effect 直接 return（零请求）；配置后 fetch `/api/tide/tasks`；筛选经 `useSearchParams` URL 同步；页面零 SQL/零文件读。`tsc -p tsconfig.check.json`（scoped，含 App.tsx）该页 0 error。
- [x] 4.2 App.tsx 路由 `/tide` + 侧栏入口 — **verify**: 路由可达；深链刷新不丢筛选（URL 同步）
  - done：`App.tsx` lazy 导入 + `<Route path="/tide">`；侧栏入口经 `RESERVED_SURFACES` 新增 `tide`（nav.tide 五语言 + glyph kanban-square + run 家族）；`test-nav-glyphs`/`test-layout-resolution`/`check-locales` 全绿。
- [~] 4.3 用 sentinel 口径验：页面在 DataTable 的 ready/empty/error/loading 四态各渲染一次 — **verify**: 四态截图或用例各一
  - 代码已实现四态分支（未接入/错误/加载/空/就绪）；**四态渲染断言留真机门**（scoped tsc 已过，未加浏览器快照用例）。

## 5. 真实验收与收口（真机门）

- [ ] 5.1 local 模式派一次真波次（小 change）→ `/api/tide/overview` 与 `/api/tide/tasks` 都能读到且一致 — **verify**: 两端数据字段对齐；gate verdict 可见
- [ ] 5.2 hosted 模式（登录后）只读可见同一台账 — **verify**: 登录 200、匿名 401、写面 404
- [ ] 5.3 `openspec validate facet-board-hardening --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 `facet-tide-console`

## Workflow follow-up

- 11.5-11.7 迁移开工前先核对本 change 任务 1 的测试基线（见 spec「测试先于组件迁移」）。
- hosted 只读面若未来需要多租户隔离，另立 change（本变更显式不做）。