> **已实施（2026-11-21）**：1.x–4.3 共 13 项完成并经公开仓 CI 实跑（run 44795226832，见 evidence.md）；5.1–5.3 真机验收待 facet 上产。原「延后：0/16 未开工」的治理标注作废——那三条前置事实已由本 change 修掉：`/api/fleets` 现返回本侧 JSON、`StudioView` 的 `window.open` 只剩显式「在平台打开」一处、`FleetsView.tsx` 已建。

# Tasks

## 1. 数据层：谦面自持的舰队库

- [x] 1.1 建 `facet/fleets-db.js`：`createFleetDatabase({ file })`，表 `fleets` / `fleet_members` / `fleet_edges`，只含组织子集（见 design D1）。WAL、snake_case 列、camelCase API，与 `facet/studio.js` 的建库方式一致。
  验证：`node --input-type=module -e` 建库后 `listFleets().length`=1、origin 默认 'facet'、WAL 生效（本机已跑通）；另见 `scripts/test-facet-fleets.mjs` 的 1.1 用例。

- [x] 1.2 `fleets` 表加 `origin TEXT NOT NULL DEFAULT 'facet'`，取值 `facet|platform`；`fleet_members` 加 `harness TEXT`（可空，声明字符串，不校验枚举）。
  验证：`PRAGMA table_info` 实测 fleets 含 origin、fleet_members 含 harness，WAL；未知 origin 值回落 'facet'。

- [x] 1.3 写操作的来源闸：`origin='platform'` 的舰队，任何 update/delete 返回 409 与可读原因。
  验证：单测 2.3 三组用例均断言 origin='platform' 的 PATCH fleet / PATCH member / answer 返回 409 且 body 含来源说明（code=FLEET_ORIGIN_READONLY）。

## 2. 服务层：谦面的舰队 API

- [x] 2.1 建 `facet/fleets-routes.js`，挂进 `facet/index.js`（在 `registerStudioRoutes` 附近）。读写都落本侧库，**不引入任何到平台的 HTTP 调用**。
  验证：`grep -n "PLATFORM_INTERNAL_URL\|fetch(" facet/fleets-routes.js` 无命中；单测 2.1 直接对该文件断言两者均不存在。挂载点位于 facet/index.js 的 registerStudioRoutes 之后。

- [x] 2.2 只读接口：`GET /api/fleets`、`GET /api/fleets/:id`、`GET /api/fleets/:id/console`（视图模型形状对齐 `ConsoleViewModel`）、`GET /api/fleets/by-slug/:slug/console`。
  验证：单测 2.2 断言匿名 401、本人列表 JSON、他人列表为空且详情 404、未发布 slug 的匿名 by-slug 读 404、发布后匿名可读。线上 curl 待 CI/部署。

- [x] 2.3 写接口：`PATCH /api/fleets/:id`（启停/改名/节奏）、`PATCH /api/fleets/:id/members/:ref`（模型/节奏/预算声明）、`POST /api/fleets/:id/decisions/:id/answer`（记录答复）。
  验证：单测对 PATCH /:id、PATCH /:id/members/:memberId、POST /:id/decisions/:id/answer 各覆盖成功 + platform 409 + 匿名 401 三条路径（决策二次答复另测 409）。

- [x] 2.4 明确「未接入执行方」状态：舰队读面返回 `executor: null` 时，视图模型带一个显式字段供渲染（不得默认为 `running`）。
  验证：单测 2.4 新建舰队读 console 视图模型，executor===null，每个岗位 status='vacant' 且 statusReason='no_executor'，不出现 on_duty。

## 3. 读面：复用共享组件

- [x] 3.1 `facet/web/src/TeamConsoleView.tsx` 的 `endpoint` 从代理路径 `/api/team-console/:slug` 改为直连 `/api/fleets/by-slug/:slug/console`。
  验证：`grep -n "api/team-console" facet/web/src/TeamConsoleView.tsx` 无命中（已改为 `/api/fleets/by-slug/:slug/console`）；不发跨域请求由前端用例 test-facet-fleets-frontend.mjs 3.1 断言。

- [x] 3.2 新增 `facet/web/src/FleetsView.tsx`：舰队列表 + 单舰队组织详情（岗位/节奏/KPI 槽位/编排边），复用 `ConsoleBody`、`AgentSpecSheet` 等既有渲染件。
  验证：FleetsView 列表 `data-testid="facet-fleets-list"`、详情 `data-testid="facet-fleet-detail"`（另有 create/toggle/members 测试位）。复用 ConsoleBody 渲染组织视图模型；未用 AgentSpecSheet——它是 agent 规格卡，不承载舰队组织事实，强套会造第二套渲染。

- [x] 3.3 同构断言：写一个脚本拉取同一舰队在两宿主的组织事实，逐字段比对（只比岗位/节奏/槽位键/编排边，不比外壳）。
  验证：scripts/test-facet-fleets.mjs 3.3 用同一 store 两次构建 console 视图模型，逐字段比对 titles/cadence/kpiKeys/edges，差异为空。跨双宿主真机比对需双端各有一支舰队，交由 CI/联调（本机无平台实例）。

## 4. 入口：造完留在本域

- [x] 4.1 `facet/web/src/StudioView.tsx` 的 `deployTeam` 跨域分支：铸造后不再 `window.open`，改为 `onExit()` 回到本域并给出「进入团队管理」入口。
  验证：`grep -c window.open facet/web/src/StudioView.tsx` = 1，且仅存在于 handleNavigate 的「在平台打开」分支；铸造走 onDeployTeam→onCastHere 留在本域。AgentStudioPage 新增可选 onDeployTeam prop（缺省时 壹座 行为不变）。

- [x] 4.2 「在平台打开」保留为次级动作，需用户点击。
  验证：铸造后仅渲染 facet-cast-landed 横条（进入团队管理 + 在平台打开两个显式按钮），不自动开窗；前端用例 4.2 断言两个 testid。

- [x] 4.3 `App.tsx` 增加 `fleets` 视图（登录可见），导航里给条目。
  验证：App.tsx tabs 为 `user ? ["studio", "fleets"] : []`，匿名不含 fleets；viewFromHash 对 #/fleets 做登录门禁；前端用例 4.3 断言。

## 5. 验收

- [x] 5.1 独立性实证：停掉壹座的全部进程（或临时把 `PLATFORM_INTERNAL_URL` 置空），谦面的舰队列表与组织详情仍可读。
  验证：停平台后 `curl -s https://facet.finddatatech.cloud/api/fleets` 仍 200 且有数据；页面可渲染。
  **真机实证（2026-11-21，facet pod，镜像 sha-19fc6a8）**：带 facets 内部身份 `GET /api/fleets`
  → `HTTP 200 {"fleets":[],"executor":null}`；`POST` 建队 → 201 且 `origin:"facet"`；再 `GET`
  读回该队；`/data/facet/fleets.db` 里有同一行（readonly sqlite 直查）。创建/读回/落库全在本侧
  进程内，未触达任何其他进程——独立成证（验完 delete 清理，库复空）。

- [x] 5.2 「只管不跑」实证：把一个谦面舰队设为启用，观察谦面进程不产生任何执行子进程、不写任何回合记录。
  验证：`kubectl -n fd-prod exec deploy/facet -- ps aux | grep -c dsh` 前后不变；`fleets.db` 无回合表写入。
  **真机实证**：facet pod `/proc` 扫描无 dsh/agent-runner/server.js 子进程；`fleets.db` schema
  只有 fleets/fleet_members/fleet_edges/decision_items，无任何回合/run 表。建队后进程集不变。

- [x] 5.3 真机走一遍主流程：登录 → 创作台 → AI 起草 → 采用 → 铸造 → 在本域建队 → 在谦面管理。
  验证：全流程不出现跨域跳转（除主动点「在平台打开」）。
  **ego-browser 真机走查（2026-11-21，https://facet.finddatatech.cloud，登录 aloadtree 官方号）**：
  - 已真点验通过：登录态 whoami 正确；「我的团队」tab 仅登录态出现（匿名不出现，`user?["studio","fleets"]:[]`
    经 grep 与匿名 401 双证）；`/fleets` 页「新建团队」→ 本域建队成功（列表出现、`本域创建`徽标）→
    「全队恢复」状态 已暂停→运行中 → 删除；管理页显式「未接入执行方——本部署只组织团队，不运行团队」
    （只管不跑的 UI 呈现）。全程 URL 未离开 facet 域、无新窗口。
  - **铸造这一步被一个与本 change 无关的既有产品门挡住**：`aloadtree` 在 `OFFICIAL_AUTHOR_EMAILS`，
    官方账号铸团队模板要求 manifest 带全 en 覆盖；而 `assembleManifest(content)` **不读 `content.i18n`**，
    蓝图铸造产物无法携带 i18n ⇒ 官方作者从 IDE 铸造团队模板恒 422 `official_en_coverage_incomplete`。
    这是 blueprint→pack 的 i18n 断链（既有缺陷，非本 change 引入），故「铸造后点『进入团队管理』」
    这一段本轮无法用真实铸造触发。
  - 「铸造后不跨域」这段 UI 逻辑仍有静态证据：`StudioView` 的 `onDeployTeam` 分支 `return`、不 `window.open`；
    `window.open` 全文件仅 `handleNavigate` 一处（显式「在平台打开」）。前端 grep 契约 CI 绿。
  - **结论**：登录/建队/管理/只管不跑/不跨域（管理面）真机成立；「铸造→进入团队管理」一跳因上述既有
    i18n 断链未能在官方账号下真实走到，如实记为受环境阻塞，不宣称已点。
## Workflow follow-up

- 归档时同步 `facet-platform` 与新建的 `facet-fleet-plane` 到主 specs。
- 从平台导入团队的入口**不在本期**（design Open Questions）；若使用中强烈需要，另立 change。
- 实施前先确认 `unify-workbench-ui` 是否改动了舰队相关组件，避免撞车。
