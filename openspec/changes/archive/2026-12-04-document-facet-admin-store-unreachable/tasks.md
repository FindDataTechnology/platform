# Tasks

## 1. 调研：facet 三条路由的现状

- [x] 1.1 确认 facet 挂载 `registerVendorRoutes` / `registerOnboardingRoutes` / `registerMarketRoutes` 时只传 `adminGroups`（`facet/index.js:229/230/240`），未传 `isAdminUser`。
- [x] 1.2 确认三个模块在缺 `isAdminUser` 时回落到「只认组」的判定（`gateway/vendors.js:249`、`gateway/vendor-onboarding.js:306`、`gateway/market.js:244`）。
- [x] 1.3 确认网关侧三条同名路由已用 `makeIsAdminUser`（含 stored admin）：`gateway/index.js:688` 构造，`:1193/1195/1210` 传入。

## 2. 调研：stored-admin 真源与可达性

- [x] 2.1 定位真源：stored admin 标志只在网关的角色文档 `roles.json`（`gateway/roles.js` 的进程内 doc），路径 `path.join(DATA_ROOT,"roles.json")`（`gateway/index.js:681`）。
- [x] 2.2 文件直读不可达：网关 `DATA_ROOT` 由 `CELL_DATA_ROOT` 决定（`gateway/index.js:89`），生产为 `/data/cells` → `/data/cells/roles.json`；平台 pod hostPath `/opt/platform`、节点 `cheap-7`。facet `FACET_DATA_ROOT=/data/facet`、hostPath `/opt/platform/facet`、节点 `cheap-8`（`fd-infra-deploy/all-services/prod/{platform,facet}.yaml`）。不同节点、不同挂载，文件不可见。
- [x] 2.3 DB 不可达：角色指派不是 DB 表，`assignmentFor` 的 db 参数只是包同一份 doc（`gateway/roles.js`）；facet 也无平台控制面 DB 访问。
- [x] 2.4 壹座内嵌身份通道不携带：`gateway/facet-proxy.js:30` 只转发 `{email, groups}`；facet `proxyIdentity` 只解析 `email`+`groups`（`facet/identity.js:8-23`）。
- [x] 2.5 facet 直连登录不经网关：facet 自己的 Logto 会话里没有网关 role store，且 stored admin 不在 Logto。
- [x] 2.6 HTTP 服务门不存在：`/api/roles/assignments` 只接受 admin 会话（`gateway/index.js:747-752`），无 `FACET_INTERNAL_TOKEN` 服务鉴权读门；现有 facet-token 门均不返回角色指派。

## 3. 结论与边界

- [x] 3.1 判定：facet 进程**结构上读不到** stored-admin（进程/节点隔离 + 身份通道只带 email/groups + 无服务读门）。按任务约定走 doc/backlog 分支，不写代码。
- [x] 3.2 记录后果：仅带 stored admin 标志、不在 `ADMIN_GROUPS=platform` 的用户，在 facet 的 vendor/onboarding/market admin 路由上仍 403；经壹座反代（`/api/vendors`、`/api/market`）同样 403 —— 与 `role-system`「stored flag 对每个 admin-gated API 生效」的要求不符。
- [x] 3.3 明确后续修复前提（不在本 change 实现）：必须新增一条权威通道（可信身份附带已解析 admin 位，或服务鉴权的角色读门），并同时覆盖内嵌与直连两条身份通道；只改 `facet/index.js` 无法满足。
- [x] 3.4 自证无运行时改动：本 change 只新增 `openspec/changes/document-facet-admin-store-unreachable/` 下的文档；`git diff --stat` 不含任何 `.js`/部署清单。
