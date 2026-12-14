# Design: add-facet-pack-dashboard-ia

## Context

谦面壳已经有「看板」这个词，但它指的是壹座 chart 资源：`#/mine` 里的 `DashboardSection` 调 `/api/resources?type=chart`，把图表链接回壹座（`facet/web/src/DashboardSection.tsx:3-8`、`facet/web/src/dashboard-resources.ts`）。pack 自带看板（`pack-native-dashboards`）的托管面同时存在：`facet/pack-dashboard-routes.js` 以沙箱 CSP 托管已装 pack 的 `dashboard` 资产，挂载于 `facet/index.js:350`（`getInstalledPack: (packId) => db.getInstalledPack(packId)`）。缺的是**壳层 IA**：谦面没有任何地方列出「本部署装了哪些 pack、哪个自带看板、怎么打开」。

反面证据（远端 main 字节）：
- `facet/index.js:236-237`：`app.all("/api/mypacks")` 与 `/api/mypacks/*` 一律 501 `INSTALL_IS_A_BASE_SURFACE` —— 读面与写面一起被堵死。
- `facet/web/src/**` 对 `pack-dashboard` 零引用（`git grep`）。
- 既有消费者已经在等这个形状：cell 的 `web/src/components/packs/MyPacksView.tsx:26-29` 用 `pack.manifest.dashboard` 判断徽标；`fixtures/.../web/core.mjs::packRows` 同样读 `p.manifest.dashboard`。因此读面必须返回**同一形状**（`{packs:[{packId,name,version,manifest,...}]}`），否则等于造第二套契约。

## Goals / Non-Goals

**Goals**
- 谦面宿主提供 `GET /api/mypacks` 只读投影，形状与 cell 的 `/api/mypacks` 一致（`{packs}` + `manifest`）。
- 壳层有稳定的「我的功能集」入口：`#/packs?view=mine`，账号控件可达、深链可刷新。
- 只有 `manifest.dashboard` 存在的 pack 才有「打开看板」；未声明无死按钮。
- 空态 / 错误态 / 来源与采样均可区分、可核对。
- 两种「看板」在标题与互链上分开：pack 自带看板 vs 壹座图表。

**Non-Goals**
- 不做安装 / 卸载 / 更新（写面仍 501，安装归壹座）。
- 不做 dashboard 的服务端渲染、不注入凭据、不改 `/api/pack-dashboard/*` 的 CSP。
- 不合并 facet CLI 的 `~/.facet/installed.json` 台账（编辑器安装与本部署安装是两套状态，首版如实只读后者）。
- 不新增顶层 hash 路由（`facet-platform` 的路由枚举不动）。

## Decisions

### D1 读面形状复用 cell 的 `/api/mypacks`
`GET /api/mypacks` 返回 `{ ok:true, sources:["installed_packs"], sampledAt, packs:[{packId,name,version,source,installedAt,updatedAt,manifest}] }`；`packs[]` 直接来自 `db.listInstalledPacks()`（`db.js:4687`）的 `hydrateInstalled` 结果（manifest 已 JSON.parse）。理由：`MyPacksView` 与 pack 自带 SPA 的 `packRows` 都读 `p.manifest.dashboard`——同形即零适配，且「形状真的对得上」有现成上游消费者。

### D2 空态、未就绪、错误三态分开
- 台账可读且有行 → `ok:true, packs:n`。
- 台账可读但零行 → `ok:true, packs:[]`（空态）。
- DB 未就绪（`db.isDbReady()===false`，`db.js:2288`）→ `ok:true, packs:[], store:{ready:false, reason:"store_not_ready"}`（诚实空态：本机没有台账，不是「读坏了」）。
- 读取抛错 → `ok:false, error:{reason:"installed_packs_unreadable", detail}`（错误态；MUST NOT 用 `packs:[]` 冒充空台账）。
与 tide 读面（`facet/tide-overview-routes.js:263-280` 的 `tide_db_missing` / `tide_db_unreadable` 二分）同一纪律，HTTP 均为 200 + `ok` 标志，前端按 `ok` 分流。

### D3 身份姿态与写面
- 读面挂在 `localPosture` 之外（两种姿态都挂），`resolveUser(req)` 为空 → 401 `{error, loginUrl}`（与 `registerTideOverviewRoutes` 一致，`facet/tide-overview-routes.js:256-262`）。local 姿态下匿名解析为 `owner@local`，可读。
- `facet/index.js` 在既有 501 stub **之前**注册 `app.get("/api/mypacks", ...)`；`app.all("/api/mypacks")` / `app.all("/api/mypacks/*")` 原样保留，所以 POST 等写方法仍落到 501（`code:"INSTALL_IS_A_BASE_SURFACE"`）。不把 stub 改成 `app.post`——收窄成一个方法会静默放开将来新增的写动词。

### D4 IA 位置：`#/packs?view=mine`
沿用 `#/fleets?view=stories|activity` 的深度视图纪律（`facet/web/src/App.tsx:124`、`hashFleetView`）：不新增顶层路由，避免动 `facet-platform` 的「routes SHALL be …」枚举。`hashPacksView(hash)` 纯函数解析 `?view=mine`，未知值回落 `market`（不空白、不改写地址）。账号控件新增 `mypacks` 项（已登录可见），点击写 hash。

### D5 看板打开规则
行内 `dashboardOf(pack)` 读 `manifest.dashboard`（与 `MyPacksView.tsx:26-29` 同判据）。存在 → 徽标 + `<a href="/api/pack-dashboard/<encodeURIComponent(packId)>/" target="_blank" rel="noreferrer">`。理由：托管路由根路径解析到声明 entry（`facet/pack-dashboard-routes.js:87-99`）；`noreferrer` 与 壹座 侧一致（`MyPacksView.tsx:273`）。未声明 → 不渲染任何同名控件（不做 disabled 占位——蓝图 ac-lpd-3 的「无死按钮」）。

### D6 命名边界与互链
新面标题 `facetShell.entries.mypacks`（zh「我的功能集」），区内小节 `facetMine.mypacks.title`（zh「Pack 自带看板」）；既有 `facetMine.dashboards.title` zh 改为「我的图表（壹座）」并在 hint 里点明来源。`#/mine` 的图表区加一条指向 `#/packs?view=mine` 的链接；新面空态/说明里加一条指向 `#/mine` 的链接。五语同步，`node scripts/check-locales.js` 是硬门；`scripts/test-facet-shell-labels.mjs` 的 `ZH_ACCOUNT` 增 `mypacks`（它钉的是「决定过的标签集」）。

### D7 模块必须进镜像
`facet/index.js` 静态 import 新模块 `./mypacks-routes.js` 后，Dockerfile 的 facet COPY 逐文件行必须同步加它——`scripts/check-facet-image-modules.mjs` 是这条纪律的执行体（头注释记录了 2026-11-21 因漏拷 `facet/plaza-export-schedule.js` 导致 facet role 线上 crashloop 的实祸）。该命令进 1.1 卡的 acceptance。

## Risks

| Risk | Mitigation |
|---|---|
| 读面透出完整 manifest（含 skill 正文） | 与 cell 的 `/api/mypacks` 同形；托管面匿名 401、local 面是 loopback 单用户；不新增跨域凭据 |
| 两套已装台账（`installed_packs` vs `~/.facet/installed.json`）被读成一套 | 空态与页面说明写明「我的功能集 = 本部署已安装的 pack；编辑器安装见 facet packs」 |
| 新增 `app.get` 与 501 stub 顺序漂移，写动词被放开 | stub 保持 `app.all` 不动；1.1 单测断言 POST 仍 501 且 GET 正常 |
| 新模块漏进 Dockerfile | `check-facet-image-modules.mjs` 进 acceptance（D7） |
| 两种「看板」再次同名 | D6 的标题 + 互链 + labels 测试（ZH_ACCOUNT/ZH_ENTRIES 决定集） |

## Migration

- 无数据迁移：只读既有 `installed_packs`。
- 无路由迁移：`#/packs` 行为不变，`?view=mine` 是新子态；`#/mine` 的图表读面逻辑不变。
- 部署面：新增一个 facet 模块 → 依赖 D7 的 Dockerfile COPY；镜像构建由 CI 判定，本机不 build。
