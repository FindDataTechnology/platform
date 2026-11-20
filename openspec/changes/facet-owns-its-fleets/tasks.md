> **延后（2026-11-21）**：0/16 未开工；三条前置事实 2026-11-20 实测仍复现（谦面 `/api/fleets` 404、`StudioView.tsx:65` 跨域 `window.open`、无舰队视图文件）。

# Tasks

## 1. 数据层：谦面自持的舰队库

- [ ] 1.1 建 `facet/fleets-db.js`：`createFleetDatabase({ file })`，表 `fleets` / `fleet_members` / `fleet_edges`，只含组织子集（见 design D1）。WAL、snake_case 列、camelCase API，与 `facet/studio.js` 的建库方式一致。
  验证：`node -e "const {createFleetDatabase}=await import('./facet/fleets-db.js'); const db=createFleetDatabase({file:'/tmp/t.db'}); db.createFleet({name:'x'}); console.log(db.listFleets().length)"` 输出 1。

- [ ] 1.2 `fleets` 表加 `origin TEXT NOT NULL DEFAULT 'facet'`，取值 `facet|platform`；`fleet_members` 加 `harness TEXT`（可空，声明字符串，不校验枚举）。
  验证：`sqlite3 /tmp/t.db ".schema fleets"` 含 `origin`；`.schema fleet_members` 含 `harness`。

- [ ] 1.3 写操作的来源闸：`origin='platform'` 的舰队，任何 update/delete 返回 409 与可读原因。
  验证：单测——建一个 `origin:'platform'` 的舰队，调 update，断言 409 且消息含来源说明。

## 2. 服务层：谦面的舰队 API

- [ ] 2.1 建 `facet/fleets-routes.js`，挂进 `facet/index.js`（在 `registerStudioRoutes` 附近）。读写都落本侧库，**不引入任何到平台的 HTTP 调用**。
  验证：`grep -n "PLATFORM_INTERNAL_URL\|fetch(" facet/fleets-routes.js` 为空（文件中不得出现跨域调用）。

- [ ] 2.2 只读接口：`GET /api/fleets`、`GET /api/fleets/:id`、`GET /api/fleets/:id/console`（视图模型形状对齐 `ConsoleViewModel`）、`GET /api/fleets/by-slug/:slug/console`。
  验证：登录后 `curl -s https://facet.finddatatech.cloud/api/fleets | head -c 200` 返回 JSON，未登录返回 401。

- [ ] 2.3 写接口：`PATCH /api/fleets/:id`（启停/改名/节奏）、`PATCH /api/fleets/:id/members/:ref`（模型/节奏/预算声明）、`POST /api/fleets/:id/decisions/:id/answer`（记录答复）。
  验证：每个接口的单测覆盖成功 + `origin=platform` 拒绝 + 未认证 401 三条路径。

- [ ] 2.4 明确「未接入执行方」状态：舰队读面返回 `executor: null` 时，视图模型带一个显式字段供渲染（不得默认为 `running`）。
  验证：新建舰队后读 console 视图模型，`executor` 为 null 且状态字段不是运行中。

## 3. 读面：复用共享组件

- [ ] 3.1 `facet/web/src/TeamConsoleView.tsx` 的 `endpoint` 从代理路径 `/api/team-console/:slug` 改为直连 `/api/fleets/by-slug/:slug/console`。
  验证：`grep -n "api/team-console" facet/web/src/TeamConsoleView.tsx` 无命中；分享页在壹座停机时仍渲染（可用 `kubectl scale` 停平台验证，或断言不发跨域请求）。

- [ ] 3.2 新增 `facet/web/src/FleetsView.tsx`：舰队列表 + 单舰队组织详情（岗位/节奏/KPI 槽位/编排边），复用 `ConsoleBody`、`AgentSpecSheet` 等既有渲染件。
  验证：列表页与详情页各有 `data-testid`；同一舰队在谦面与壹座的组织事实逐字段一致（脚本对比两边 console 视图模型）。

- [ ] 3.3 同构断言：写一个脚本拉取同一舰队在两宿主的组织事实，逐字段比对（只比岗位/节奏/槽位键/编排边，不比外壳）。
  验证：脚本对至少一支双端存在的舰队跑通；差异为空。

## 4. 入口：造完留在本域

- [ ] 4.1 `facet/web/src/StudioView.tsx` 的 `deployTeam` 跨域分支：铸造后不再 `window.open`，改为 `onExit()` 回到本域并给出「进入团队管理」入口。
  验证：`grep -n "window.open" facet/web/src/StudioView.tsx` 只剩「在平台打开」那个显式动作。

- [ ] 4.2 「在平台打开」保留为次级动作，需用户点击。
  验证：铸造完成后不出现自动新窗口；手动点该动作才跳转。

- [ ] 4.3 `App.tsx` 增加 `fleets` 视图（登录可见），导航里给条目。
  验证：登录后导航出现「我的团队」入口；匿名不出现。

## 5. 验收

- [ ] 5.1 独立性实证：停掉壹座的全部进程（或临时把 `PLATFORM_INTERNAL_URL` 置空），谦面的舰队列表与组织详情仍可读。
  验证：停平台后 `curl -s https://facet.finddatatech.cloud/api/fleets` 仍 200 且有数据；页面可渲染。

- [ ] 5.2 「只管不跑」实证：把一个谦面舰队设为启用，观察谦面进程不产生任何执行子进程、不写任何回合记录。
  验证：`kubectl -n fd-prod exec deploy/facet -- ps aux | grep -c dsh` 前后不变；`fleets.db` 无回合表写入。

- [ ] 5.3 真机走一遍主流程：登录 → 创作台 → AI 起草 → 采用 → 铸造 → 在本域建队 → 在谦面管理。
  验证：全流程不出现跨域跳转（除主动点「在平台打开」）。

## Workflow follow-up

- 归档时同步 `facet-platform` 与新建的 `facet-fleet-plane` 到主 specs。
- 从平台导入团队的入口**不在本期**（design Open Questions）；若使用中强烈需要，另立 change。
- 实施前先确认 `unify-workbench-ui` 是否改动了舰队相关组件，避免撞车。
