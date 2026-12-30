# Tasks

## 1. P0 现状盘点与改版蓝图（本 change）

- [x] 1.1 盘点 `origin/main` `5a1f722517` 的导航注册表（`RESERVED_SURFACES`、pack-declared、`comm` 硬编码）、路由、页面与数据源，覆盖 18 个导航面 + 非导航工作面
- [x] 1.2 新增 `docs/workbench-ia-audit.md`：逐项盘点表、零入口/对象地址/`run-now-view` 缺口诊断、五区归并映射、工作台四块数据契约、对象地址矩阵、P1–P4 迁移拆分
- [x] 1.3 新增 `proposal.md`、`design.md`、`specs/tide-workbench/spec.md`、`tasks.md`（P0 只改文档/规格）
- [x] 1.4 运行 `npx openspec validate redesign-tide-workbench --strict` 并记录结果（`Change 'redesign-tide-workbench' is valid`）
- [x] 1.5 运行 `git status`/`git diff --stat` 确认仅新增 `docs/workbench-ia-audit.md` 与 `openspec/changes/redesign-tide-workbench/*`（无 `web/*`、`packages/*`、`server/*`、`lib/*` 运行时改动）

## 2. P1 壳层 + 工作台首页（后续实现 change）

- [x] 2.1 `packages/core/src/lib/surfaces.ts`：`RESERVED_SURFACES` 增 `workbench`；新增 `NAV_ZONES`（五区成员表）；`FACTORY_PRESETS.standard-snapshot`/`simple` 增 `workbench`；默认 landing 改 `/workbench` 并保留 `/chat` 回退；`NAV_GLYPH_IDS.workbench`；`comm` 迁入注册表并移除 `Sidebar.tsx` 的 `COMM_NAV_ENTRY`
- [x] 2.2 `Sidebar.tsx`：渲染五区（多成员区为可折叠区组 + 成员列表，单成员 chat 为直接入口），保留会话列表/项目切换器/折叠轨/设置/Workbench 定制；移除 flat nav 与硬编码 comm；区隐藏时不出现空区
- [x] 2.3 新增 `WorkbenchPage`（`/workbench`）与 `web/src/lib/workbench.ts` 纯函数：实现 等我处理/正在进行/卡住异常/我的工作空间 四块，独立 loading/empty/error/disabled，标注截至时间，不假装实时
- [x] 2.4 数据接入复用既有读面与 `runAction`：`/api/inbox`、`/api/flows/board`、`/api/fleets`、`/api/machines`、`/api/projects`+overview、`/api/resources`、chat store、已加载 cron 投影；alive 标记丢弃过期响应 + 60s 轮询；不请求 pack 门控的 knowledge/memory/zhiyu
- [x] 2.5 `App.tsx` 路由新增 `/workbench` 并保留全部既有路由；`resolveLanding` 覆盖 workbench 隐藏回退 `/chat`；命令面板改为从 `NAV_ZONES` 分组派生
- [x] 2.6 全部 web locale（zh-CN/en/es/fr/ja）补齐 nav/workbench/领域入口词条并通过 `check:locales`（含 `nav.zone.` 动态前缀登记）；更新 `e2e/layout.spec.js`、`nav-collapse`、`sidebar-collapse`、`app.spec.js` 等 nav 断言
- [x] 2.7 新增 `scripts/test-workbench-redesign.mjs`（工作台纯函数/无假 0/五区/landing 回退）与 `e2e/workbench-redesign.spec.js`（四块渲染、五区与旧 URL、零入口、focus 缺失态）；`e2e/layout.spec.js` 验证 desktop `fleet` 仍过滤

## 3. P2 归属收口与零入口修复

- [x] 3.1 将 `comm` 纳入 `NAV_ZONES` 运行协作区与布局预设；核对其 testid/图标/预设切换
- [x] 3.2 将 `abilities`、`domains`、`product-blueprints` 加入能力供给区，`office` 加入知识资产区；`abilities/board` 作为能力目录子视图入口；`recruitment` 从领域方案页提供入口
- [x] 3.3 侧栏每区成员列表列出本区全部可见成员；`e2e/layout.spec.js` 对默认部署 canonical 面逐个断言 `nav-<slug>` 可见，`e2e/workbench-redesign.spec.js` 钉住新增零入口
- [x] 3.4 本 change 的 `specs/tide-workbench/spec.md` 已覆盖新增 delta；旧规格归档/合并留待合入后执行

## 4. P3 统一对象地址与 Inspector

- [x] 4.1 扩展 `lib/object-kinds.js`：登记 `project`、`session`、`task`、`flow-card`、`machine`、`resource`（地址与 summary cap 见 design.md D5）
- [x] 4.2 扩展 `server/routes/objects.js` + `web/src/lib/object-links.ts`：为六类对象提供只读投影读面（沿用 `{kind,id,summary,edges}` 信封），未知 kind/对象缺失返回 404，越权 403
- [x] 4.3 目标页支持 `?focus=<kind>:<id>`：`ProjectsPage`、`TasksPage`、`FlowBoardPage`、`MachinesPage`、`ResourcesPage`（`ChatPage` 已支持 session 参数），缺失时渲染 `object-focus-missing` 同款状态
- [x] 4.4 工作台/收件箱决策/五类目标页统一通过 `objectUrl()` 生成链接；新增 `ObjectFocusInspector` 只读共享对象 Inspector（经 `/api/objects/:kind/:id` 展示 summary + edges）并接入五个目标页
- [x] 4.5 单测 + e2e：六类 `objectUrl` 往返（`object-links.test.ts` + `test-workbench-redesign.mjs`）、`/api/objects` 读面（`test-objects-route.mjs`）、未知 kind/缺失对象态（`workbench-redesign.spec.js`）、目标页高亮定位

## 5. P4 移动端与清理（按需）

- [x] 5.1 v1 保持 `MOBILE_PRIMARY_SLUGS` 不变（仍 chat/projects/machines/inbox）；web 五区 + More drawer 可达全部面，`test/mobile-entries.test.mjs` 9/9 通过
- [x] 5.2 清理退役 `NAV_FAMILIES` 展示逻辑/旧 flat nav 测试断言，保留必要兼容导出；`blueprints` 继续只做 Studio 重定向
- [ ] 5.3 归档 change 并合并 spec delta（在用户确认合入/上线后执行；代码、测试与文档验收记录已在本分支完成）
