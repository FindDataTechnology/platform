# Tasks

## 1. dashboard 段 spec 与校验

- [ ] 1.1 `lib/pack-dashboard-spec.js`：dashboard 段 spec（entry/assetsDir/title/height）+ 校验函数（entry 在 assetsDir 内、禁 FORBIDDEN_DECLARATION_KEYS、禁 dotfile） — **verify**: 三负例（entry 穿越 / 含 url 键 / assetsDir 逃逸）各可独立红；合法声明绿
- [ ] 1.2 `lib/pack-manifest.js` 接入：`dashboard` 段可选；与 `console` 并存不互斥；`PACK_LIMITS.maxDashboardBytes`（默认 2MB） — **verify**: 既有 pack 全量校验回归绿（无 dashboard 段的 pack 零影响）
- [ ] 1.3 单测：dashboard 段在 manifest 校验器、安装器、市场发布门三处行为一致（同一 spec 单源） — **verify**: 三处引用同一 spec 模块（grep 无第二份键表）

## 2. 安装落盘与知情

- [ ] 2.1 `pack-store.js` 安装/更新：`dashboard.assetsDir` 内文件落盘（复用 skill.files 的落盘与 safePackagePath）、逐文件哈希记录、超 maxDashboardBytes 拒装、更新时按资产集差量替换与旧文件清理 — **verify**: 安装一个带 dashboard 的夹具 pack：文件落盘、哈希可查、超限夹具拒装、更新夹具旧文件被清
- [ ] 2.2 安装/更新预览：展示「含自定义 dashboard（标题/文件数/字节数）」 — **verify**: 预览 API 输出含该字段；前端预览组件渲染

## 3. facet 沙箱托管

- [ ] 3.1 `facet/pack-dashboard-routes.js`：`GET /api/pack-dashboard/:packId/*`——只服务已装 pack assetsDir 内文件；双重 containment（词法 + realpath）；dotfile 403；未知 pack 404 — **verify**: 正/负例各若干（穿越、跨包伪装、dotfile、未知 pack）
- [ ] 3.2 安全头：`Content-Security-Policy: sandbox allow-scripts`（无 allow-same-origin）；MIME 白名单（html/js/css/图片/字体/json，其余 octet-stream 附件化）；零凭据注入 — **verify**: 响应头断言测试；HTML 以 text/html + sandbox CSP 返回
- [ ] 3.3 `facet/index.js` 挂载（local 与 hosted 均可——托管是只读公开数据，不需要 local-only） — **verify**: facet 起服后 standalone 打开夹具 dashboard 可用

## 4. tide dashboard 应用（首个实例）

- [ ] 4.1 `fleet-packs/tide/tide-coding-fleet/web-src/`：静态 SPA 源（用 facet-components 的范式件：KPIRow+DashboardGrid+DataTable+FilterBar+States）——KPI 六项 / 波次泳道 / 任务表（真分页+gate missing 展开+证据链接）/ pack 发现管理面（已装/可更新/在册浏览，含 dashboard 标记） — **verify**: 本地 dev server 全功能可用；数据来自 /api/tide/overview、/api/tide/tasks、catalog 读端点
- [ ] 4.2 构建产物进 `web/`（提交产物；单文件 HTML 或小 bundle ≤2MB）+ manifest `dashboard` 段 — **verify**: pack 校验绿；安装后托管可用
- [ ] 4.3 真分页断言：45 条夹具下第 2/3 页内容变化（不复刻旧页 `onPageChange: () => undefined` 的假分页） — **verify**: 组件测试或 e2e 一条

## 5. 三通道嵌入

- [ ] 5.1 standalone：浏览器直开托管 URL — **verify**: 真实数据渲染
- [ ] 5.2 facet embedded：facet 侧入口打开已装 pack 的 dashboard — **verify**: 同资产同功能
- [ ] 5.3 壹座 external-service：catalog 增一条（指向 facet 托管地址）+ `/external/:appId` iframe — **verify**: 壹座登录后打开，功能与 standalone 一致

## 6. 壹座 /tide 退役

- [ ] 6.1 对照验收：旧 `/tide` 页的任务/筛选/证据链接三项在新嵌入面均存在 — **verify**: 对照清单逐项勾
- [ ] 6.2 退役：删 `web/src/pages/TideBoardPage.tsx`（或改重定向到嵌入面）；清理 App.tsx 路由与 nav 项 — **verify**: 构建绿；`/tide` 行为符合选择（重定向或引导）
- [ ] 6.3 `openspec validate pack-native-dashboards --strict` + 归档 — **verify**: 退出码 0；主 specs 出现两个新能力

## Workflow follow-up

- dashboard 的写动作（取消任务等）不在本 change（只读首版）；宿主面按钮或后续受控写通道另议。
- pack 更新时 dashboard 资产差量替换与 skill.files 的更新纪律对齐（实施 2.1 时核）。
- `story-driven-blueprint` 的未来故事面板若需要「复杂面」，可直接复用本机制（pack dashboard）而非再扩 console 块。
