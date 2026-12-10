# Proposal

## Why

任务管理看板与任务派发已经是 facet 的固有能力，规格齐备、实现完整，但三个结构性缺口让它「有而不硬」：

1. **875 行零测试**：`facet/board-dispatch.js`（wave 派发 / 岗位派活 / 任务面板三组路由）无任何单测。这是全仓最重的无测试业务模块之一，而它写的是 tide 台账——错了就是错账。
2. **只活在 local mode**：`facet/index.js:265` 只在 loopback + 无登录时挂载。安全前提成立（派发=起进程），但后果是 hosted facet 与壹座都没有任何 tide 视窗——用户在 hosted/壹座里派完活就看不了进度，只能回本机 `facet board` 或 CLI。
3. **读面分裂**：任务级读面（`/api/fleets/:id/tasks`）绑在 fleet 路由下，tide 台账的全局视图（`/api/tide/overview`）是另一个模块——「按 change 看所有任务」「按波次看 gate 分布」这类跨 fleet 视角没有正式端点。

同时 11.5-11.7 的 component 迁移会路过这些页面，测试缺失使迁移无法验证「行为等价」。

## What Changes

- **测试补齐**：`facet/board-dispatch.js` 抽纯函数（wave 校验、card 组装、task 面板投影已部分纯化）并补 `board-dispatch.test.mjs`——覆盖三类拒绝（无 ACP agent 零残留、开波失败 409、重复 card 不丢），复用既有 `tide-overview-routes.test.mjs` 的夹具风格。
- **hosted 只读板**：tide 台账投影（`buildTideOverview`）在 hosted 模式以**认证后只读**挂载（任何登录用户可看本部署的任务/wave/gate，不可派发）；派发写面继续 local-only。规格上把 `facet-local-board` 的「看板入口」拆成「读面（hosted 可挂）」与「写面（local-only）」两档。
- **全局任务读面**：新增 `GET /api/tide/tasks?change=&status=`（只读投影 task_ledger + gate verdict），与 `/api/tide/overview`（wave 级）互补；`/api/fleets/:id/tasks` 保留为 fleet 筛选视图。
- **壹座入口**：壹座新增 `/tide` 页（读 hosted facet 的只读端点，配置驱动；未配置时如实显示「未接入」）。这是「壹座看得到自己派出去/facet 在跑的活」的最小面。

## Capabilities

### New Capabilities

- `facet-tide-console`: facet/壹座 对 tide 台账的分层读面——local 写面 + hosted 只读面 + 全局任务视图（按 change/status/gate 过滤），以及 board-dispatch 的测试契约。

### Modified Capabilities

（无——`facet-local-board` / `facet-board-dispatch` 的既有要求全部保留；本 change 以新增能力表达「读面放宽、写面不变」的增量。归档后如需收紧旧规格的措辞，另开小 change。）

## Impact

- 代码：`facet/board-dispatch.js`（抽纯函数，行为不变）、`facet/tide-overview-routes.js`（增 `/tasks` 端点 + hosted 挂载开关）、`facet/index.js`（挂载条件拆分 read/write）、`web/src/pages/`（新增 `TideBoardPage`，读通用端点）、`web/src/App.tsx`（路由）。
- 测试：新增 `facet/board-dispatch.test.mjs`（目标覆盖三类拒绝 + card 组装 + 面板投影）；`tide-overview-routes.test.mjs` 增 `/tasks` 用例。
- 部署：hosted facet 的只读端点走既有认证（`resolveUser`）；无新表、无 schema 变更。
- 与 11.5-11.7 关系：本 change 的测试先落，component 迁移才有行为等价的判据；`TideBoardPage` 自身也用 facet-components（DataTable + FilterBar + States）做第一个「新页面直接按范式写」的示范（不欠技术债的写法）。
- 验收（真实数据）：本机 local board 上派一次真波次 → `/api/tide/tasks` 与 `/api/tide/overview` 都能读到；hosted 模式（登录后）能只读看到同一台账；壹座 `/tide` 页（配置后）显示同一数据；board-dispatch 测试全绿。
