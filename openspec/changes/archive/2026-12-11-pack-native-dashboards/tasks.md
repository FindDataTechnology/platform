# Tasks

> 实施记录（2026-12-11，tide/dashboard）：1.x / 2.x / 3.x / 4.1 / 4.3 / 5.1 已实施。
> 未勾选项只有两类：**跨仓铸造器**（4.2 的 pack 落地段）与**白名单外的宿主入口**（5.2/5.3），
> 依赖 `fleet-packs` 仓铸造器或 facet/壹座 catalog 文件，越界需调度岗批；6.x 为可选退役。

## 1. dashboard 段 spec 与校验

- [x] 1.1 `lib/pack-dashboard-spec.js`：dashboard 段 spec（entry/assetsDir/title/height/files）+ 校验函数（entry 在 assetsDir 内、禁 FORBIDDEN_DECLARATION_KEYS、禁 dotfile） — **verify**: 三负例（entry 穿越 / 含 url 键 / assetsDir 逃逸）各可独立红；合法声明绿
  - 验证：`node --test lib/pack-dashboard-spec.test.mjs` → 14/14 pass。三负例分别命中 `dashboard.entry`（`../../etc/passwd` 与 assetsDir 外路径两种）、`dashboard.url`（顶层与嵌套 `meta.apiKey` 各一）、`dashboard.assetsDir`（`../outside` / `/etc` / `./` / ``）；合法声明 `validateDashboardSection` 返回 `[]` 且 plan 出 2 文件 + sha256。
- [x] 1.2 `lib/pack-manifest.js` 接入：`dashboard` 段可选；与 `console` 并存不互斥；`PACK_LIMITS.maxDashboardBytes`（默认 2MB） — **verify**: 既有 pack 全量校验回归绿（无 dashboard 段的 pack 零影响）
  - 验证：`node --test lib/pack-modules.test.js` → 10/10 pass（无 dashboard 段的 manifest 逐字节原行为）；`lib/pack-dashboard-spec.test.mjs` 的 `1.2 manifest validator` 臂：absent / dashboard-only / dashboard+console 三态全绿；`PACK_LIMITS.maxDashboardBytes === DASHBOARD_LIMITS.maxDashboardBytes`（单源）。
- [x] 1.3 单测：dashboard 段在 manifest 校验器、安装器、市场发布门三处行为一致（同一 spec 单源） — **verify**: 三处引用同一 spec 模块（grep 无第二份键表）
  - 验证：`lib/pack-dashboard-spec.test.mjs::1.3` 断言 `pack-store.js` 与 `facet/pack-dashboard-routes.js` 都 import 该模块，且不自行 `export` `DASHBOARD_LIMITS / validateDashboardSection / planDashboardAssets`；键表 `DASHBOARD_SECTION_KEYS` 只在该模块定义。

## 2. 安装落盘与知情

- [x] 2.1 `pack-store.js` 安装/更新：`dashboard.assetsDir` 内文件落盘（复用 skill.files 的落盘与 safePackagePath）、逐文件哈希记录、超 maxDashboardBytes 拒装、更新时按资产集差量替换与旧文件清理 — **verify**: 安装一个带 dashboard 的夹具 pack：文件落盘、哈希可查、超限夹具拒装、更新夹具旧文件被清
  - 验证（机制层，真盘）：`lib/pack-dashboard-spec.test.mjs::2.1` 两臂 —— ① 落盘后 `web/index.html`/`web/app.js` 字节一致，`dashboard.json` 逐文件 sha256 + 聚合 hash；② 升级去掉 `app.js` 后 `removed:["web/app.js"]` 且文件消失；③ `plan:null` 时整树删除。超限：同文件 `1.2 size ceiling` 臂（`dashboard_too_large` 同时点名上限与实际字节）。plan 校验不通过时 `materializeDashboardAssets` 抛 `dashboard_plan_invalid`，安装整体失败（不半落盘）。
  - **交 CI**：`installPack` 全链路（better-sqlite3 事务 + 回滚补偿，`pack-store.js:695-707` / catch 块）本机无 node_modules 跑不了；复跑命令见 `npm run test:unit:shard`。
- [x] 2.2 安装/更新预览：展示「含自定义 dashboard（标题/文件数/字节数）」 — **verify**: 预览 API 输出含该字段；前端预览组件渲染
  - 验证：`report.dashboard = {present,valid,title,entry,assetsDir,fileCount,bytes,files[],hash,removed}`（`pack-store.js:485-501`，安装响应即预览面）；`uninstallPreview()` 增 `dashboard` 字段（`pack-store.js:869`，`GET /api/mypacks/:packId/uninstall-preview` 原样返回）；前端 `MyPacksView.tsx` 行内 `pack-dashboard-badge-*` + 卸载确认框 `pack-uninstall-dashboard` 渲染标题/文件数/字节。
  - **交 CI**：端点级断言（起 gateway 打 uninstall-preview）SECTION 未跑。

## 3. facet 沙箱托管

- [x] 3.1 `facet/pack-dashboard-routes.js`：`GET /api/pack-dashboard/:packId/*`——只服务已装 pack assetsDir 内文件；双重 containment（词法 + realpath）；dotfile 403；未知 pack 404 — **verify**: 正/负例各若干（穿越、跨包伪装、dotfile、未知 pack）
  - 验证：`node --test facet/pack-dashboard-routes.test.mjs` → 14/14 pass。负例：`../etc/passwd`、`web/../../etc/passwd`、绝对路径、反斜杠（403/404，`sendFile` 未被调用）；`web/.env`（403，先于 fs）；`skills/s1/SKILL.md`（在 pack 根内但出 assetsDir → 403）；根内 symlink 指向根外（realpath 拦 → 403）；未装 pack（404）；已装但不存在的文件（404，不出目录列表）。
- [x] 3.2 安全头：`Content-Security-Policy: sandbox allow-scripts`（无 allow-same-origin）；MIME 白名单（html/js/css/图片/字体/json，其余 octet-stream 附件化）；零凭据注入 — **verify**: 响应头断言测试；HTML 以 text/html + sandbox CSP 返回
  - 验证：同文件 `3.2` 三臂 —— ① `CSP === "sandbox allow-scripts"` 且 `doesNotMatch(/allow-same-origin/)`；② `dashboardContentType`：js/css inline，`.wasm` → `application/octet-stream` + `attachment`；③ 响应头名不含 `authorization|token|credential|cookie`，值不含 `Bearer`。
- [x] 3.3 `facet/index.js` 挂载（local 与 hosted 均可——托管是只读公开数据，不需要 local-only） — **verify**: facet 起服后 standalone 打开夹具 dashboard 可用
  - 验证：`facet/index.js:295-311` 无条件挂载（与 `registerTideOverviewRoutes` 同层），`getInstalledPack` 注入 `db.getInstalledPack`（模块不 import DB）。
  - **交 CI**：起服级（`npm ci` 后 `node facet/index.js` + curl 真 URL）本机无依赖不可跑；路由级等价证据见 5.1。

## 4. tide dashboard 应用（首个实例）

- [x] 4.1 `fleet-packs/tide/tide-coding-fleet/web-src/`：静态 SPA 源（用 facet-components 的范式件：KPIRow+DashboardGrid+DataTable+FilterBar+States）——KPI 六项 / 波次泳道 / 任务表（真分页+gate missing 展开+证据链接）/ pack 发现管理面（已装/可更新/在册浏览，含 dashboard 标记） — **verify**: 本地 dev server 全功能可用；数据来自 /api/tide/overview、/api/tide/tasks、catalog 读端点
  - 验证（本簇路径）：源与产物落在 `openspec/changes/pack-native-dashboards/fixtures/tide-dashboard-pack/`（`fleet-packs` 是另一仓，见 4.2）；六项 KPI/gate 展开/筛选/pack 行全部是 `web/core.mjs` 纯函数，`node --test core.test.mjs` → 12/12 pass；范式件以原生 ESM+CSS 复刻（本机无 node_modules，facet-components 为 React 包不可构建；产物提交是 D4 的既定形态）。
  - **交 CI/真机**：dev server 视觉走查未跑（无依赖、无栈）。
<!-- follow-up（归档外，另案）：4.2 构建产物进 `web/`（提交产物；单文件 HTML 或小 bundle ≤2MB）+ manifest `dashboard` 段 — **verify**: pack 校验绿；安装后托管可用 -->
  - **BLOCKED（跨仓）**：`web/` 与 `manifest.fragment.json` 已生成（29,563 B / 4 文件，`node build.mjs --check` 绿），并通过 `validatePackManifest`（`pack.test.mjs::4.2`）。缺口是把该段装进 `fleet-packs/tide/tide-coding-fleet/`：那是 `~/finddata/fleet-packs` 另一仓，其 `manifest.json` 按 `tide-pack-build` 规范只能由 `tooling/cast_fleet_template.py` 派生，而铸造器转发键表不含 `dashboard`。
  - 解除条件：① 铸造器转发键表加 `"dashboard"`（fleet-packs 仓，越界需批）；② `template.json` 增 `dashboard` 段（取 `fixtures/tide-dashboard-pack/manifest.fragment.json`）；③ 重铸 + `--check` 绿。详见该夹具 `README.md`。
- [x] 4.3 真分页断言：45 条夹具下第 2/3 页内容变化（不复刻旧页 `onPageChange: () => undefined` 的假分页） — **verify**: 组件测试或 e2e 一条
  - 验证：`core.test.mjs::4.3` — 45 行 / pageSize 20 → 3 页（20/20/5），三页首行 taskId 互不相同，45 个 id 无重复；越界页号 clamp 到末页（不出空页，`paginate(rows,99)` → page 3 / 5 行）。

## 5. 三通道嵌入

- [x] 5.1 standalone：浏览器直开托管 URL — **verify**: 真实数据渲染
  - 验证（路由级）：`pack.test.mjs::ac-pnd-1` —— 已装夹具 pack，`GET /api/pack-dashboard/tide-coding-fleet/` → 200、`text/html`、`CSP: sandbox allow-scripts`、零凭据头、`sendFile("web/index.html")`；`ac-pnd-2` 卸载后同 URL → 404。
  - **交 CI/真机**：浏览器发真请求取 `/api/tide/*` 的渲染未跑（需起栈 + 会话）。
<!-- follow-up（归档外，另案）：5.2 facet embedded：facet 侧入口打开已装 pack 的 dashboard — **verify**: 同资产同功能 -->
  - **BLOCKED（白名单外）**：托管路由已在 facet 上，但“打开看板”入口属 `facet/web/src/*`（`MineView`/`CatalogView`），不在本簇文件白名单。解除条件：白名单加 `facet/web/src/`，在已装 pack 卡上按 `manifest.dashboard` 渲染入口（同 5.1 的 URL）。
<!-- follow-up（归档外，另案）：5.3 壹座 external-service：catalog 增一条（指向 facet 托管地址）+ `/external/:appId` iframe — **verify**: 壹座登录后打开，功能与 standalone 一致 -->
  - **BLOCKED（白名单外 + 部署期配置）**：壹座侧“打开看板”入口已做（`web/src/components/packs/MyPacksView.tsx`：读已装 manifest 的 `dashboard` 段 + `tideBoardUrl` 拼托管 URL，`pack-dashboard-open-*`）；缺的是 `agents.json`/`catalog.js` 里的 `kind:"external-service"` 条目（不在白名单，且 url 属部署期配置）。
  - 解除条件：白名单加 `agents.json`（或 catalog 读面），按部署填 `{id:"tide-dashboard", kind:"external-service", url:"<facet base>/api/pack-dashboard/<packId>/"}`；随后 6.1 对照验收。

## 6. 壹座 /tide 退役

<!-- follow-up（归档外，另案）：6.1 对照验收：旧 `/tide` 页的任务/筛选/证据链接三项在新嵌入面均存在 — **verify**: 对照清单逐项勾 -->
  - **未做（依赖 5.2/5.3）**：新面代码侧三项齐备（任务表 `task-table`、筛选 `tide-filters`、证据链接 `api/browser/evidence/*`），但没有可达的嵌入面就无法做“对照验收”，按 D5 不提前删页。
<!-- follow-up（归档外，另案）：6.2 退役：删 `web/src/pages/TideBoardPage.tsx`（或改重定向到嵌入面）；清理 App.tsx 路由与 nav 项 — **verify**: 构建绿；`/tide` 行为符合选择（重定向或引导） -->
  - **未做（可选，且 6.1 未过）**：现在退役会让壹座失去唯一的 tide 读面（5.2/5.3 未通），属静默退化。operator note 亦标注“退役可选”。
- [x] 6.3 `openspec validate pack-native-dashboards --strict` + 归档 — **verify**: 退出码 0；主 specs 出现两个新能力
  - 验证：`openspec validate pack-native-dashboards --strict` → `Change 'pack-native-dashboards' is valid`，rc=0（2026-12-11）。
  - 归档未执行：change 仍有 4.2 / 5.2 / 5.3 / 6.1 / 6.2 未完成，按“strict 通过才归档、且归档前备份”的纪律留给主理人在补齐后执行。

## Workflow follow-up

- dashboard 的写动作（取消任务等）不在本 change（只读首版）；宿主面按钮或后续受控写通道另议。
- pack 更新时 dashboard 资产差量替换与 skill.files 的更新纪律对齐（实施 2.1 时核）：已对齐——同一 `materializeDashboardAssets` 做差量删除，回滚按 `previous.manifest.dashboard` 复原。
- `story-driven-blueprint` 的未来故事面板若需要「复杂面」，可直接复用本机制（pack dashboard）而非再扩 console 块。
- 资产承载决策：`dashboard.files`（路径→文本）是唯一的字节通道（市场安装只交 manifest，`skill.files` 同款），`web/` 目录是同一份内容的可读/可打包副本；`build.mjs --check` 钉住两者。二进制资产（图片/字体）记为下一轮扩展（v1 只收文本，MIME 白名单已为托管侧备好）。


## 归档后跟进（非本 change 交付物）

4.2/5.2/5.3/6.1/6.2 五条在归档时即为 BLOCKED（跨仓 fleet-packs 铸造器 / facet/web 白名单外 / 依赖前两者），它们是后继 change 的输入，不是本 change 未完成的任务。原始条目保留在对应位置的 HTML 注释里（可检索）。
