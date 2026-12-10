# Tasks

## 1. board-dispatch 测试契约（先行）

- [ ] 1.1 新建 `facet/board-dispatch.test.mjs`：三类拒绝路径——① 无 ACP agent 零残留（台账逐字节一致 + 结构化拒绝码）；② 重复开波返回既有 waveId（wave 行数不变）；③ 坏 card 逐条上报不拖垮整批 — **verify**: 三类断言全绿；用注入夹具（ledger/git/agentProbe 桩）驱动，不依赖真进程
- [ ] 1.2 补 card 组装断言：`boardTaskId` 确定性、`fileWhitelist: ["./"]`、`runCwd` 落卡、acceptance ticks 形状 — **verify**: 组装结果与 `buildTideTaskCard` 契约逐字段一致
- [ ] 1.3 如 1.1 需要，按 D4 做最小纯化抽取（只抽拒绝判定链，路由 handler 形状不变） — **verify**: 抽取后既有路由行为不变（1.1 在抽取前后都绿）

## 2. 读写挂载拆分

- [ ] 2.1 `facet/index.js`：写面路由（wave/dispatch、assign）整体只在 local 姿势下 `app.use`；hosted 时路由不存在 — **verify**: 挂载矩阵测试——local 无登录（读写都在）、hosted 已登录（读在写不在）、hosted 匿名（写在不在、读 401）
- [ ] 2.2 读面（overview）在 hosted 的 `loginEnabled` 下挂 `requireUser` 包装 — **verify**: hosted 匿名 401 不回落 owner@local；已登录 200

## 3. 全局任务读面 `/api/tide/tasks`

- [ ] 3.1 `facet/tide-overview-routes.js` 增 `GET /api/tide/tasks`：只读投影 task_ledger + gate verdict，支持 `change=`/`status=` 过滤，响应含 `sources` — **verify**: 过滤用例（change/status/组合）；台账零写入断言（请求前后 `task_events` 计数一致）
- [ ] 3.2 补 `tide-overview-routes.test.mjs` 用例覆盖新端点 — **verify**: `node --test facet/tide-overview-routes.test.mjs` 全绿

## 4. 壹座 `/tide` 页（范式示范）

- [ ] 4.1 新建 `web/src/pages/TideBoardPage.tsx`：DataTable（任务行：change/status/gate/更新时间）+ FilterBar（change/status，URL 同步）+ States（四态；未接入态含配置指引）；端点来自 env `TIDE_BOARD_URL` — **verify**: 未配置时零请求、显示「未接入」；配置后渲染真实数据；页面代码零 SQL/零文件读
- [ ] 4.2 App.tsx 路由 `/tide` + 侧栏入口 — **verify**: 路由可达；深链刷新不丢筛选（URL 同步）
- [ ] 4.3 用 sentinel 口径验：页面在 DataTable 的 ready/empty/error/loading 四态各渲染一次 — **verify**: 四态截图或用例各一

## 5. 真实验收与收口

- [ ] 5.1 local 模式派一次真波次（小 change）→ `/api/tide/overview` 与 `/api/tide/tasks` 都能读到且一致 — **verify**: 两端数据字段对齐；gate verdict 可见
- [ ] 5.2 hosted 模式（登录后）只读可见同一台账 — **verify**: 登录 200、匿名 401、写面 404
- [ ] 5.3 `openspec validate facet-board-hardening --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 `facet-tide-console`

## Workflow follow-up

- 11.5-11.7 迁移开工前先核对本 change 任务 1 的测试基线（见 spec「测试先于组件迁移」）。
- hosted 只读面若未来需要多租户隔离，另立 change（本变更显式不做）。
