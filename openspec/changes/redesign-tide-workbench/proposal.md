# Change: redesign-tide-workbench

## Why

Tide 工作面已经比 2026-11 上一次 IA 重构时复杂得多：默认导航有 16 个 registry 面（桌面 17 个）+ 客户端硬追加的 `comm`，按 4 个家族和独立项混排；`projects`、`machines`、`tide`、`comm`、`/abilities`、`/domains`、`/office`、`/product-blueprints`、`/recruitment` 等新能力不断以“再加一个入口/路由”的方式进入，导致：

- 用户打开 Tide 看不到“今天需要我处理什么 / 什么在跑 / 什么卡住 / 我的工作空间”，`run-now-view` 规格要求的“此刻”聚合只落在 `/inbox` 页内三个计数卡；
- `/product-blueprints`、`/office`、`/recruitment` 是零入口页面；`/domains`/`/abilities` 只有单点链；`comm` 绕过注册表与布局解析，不能按角色预设隐藏/排序；
- 统一对象地址（`lib/object-kinds.js` + `/api/objects`）只覆盖 fleet 域，工作台无法统一打开项目/会话/任务/卡片/机器/资源的对象详情；
- 现有 `NAV_FAMILIES` 只有一层，继续加能力只会继续膨胀侧栏。

本 change 先完成 P0：**现状盘点 + 目标 IA + 对象模型 + 可执行迁移拆分**，不修改运行时代码。

## What Changes

- 新增 `docs/workbench-ia-audit.md`：18 个导航面（含 `comm`）及非导航工作面的逐项盘点（路由、页面、数据源、门槛、当前分组、问题、目标归属），并给出五区映射、工作台四块数据契约、对象地址矩阵和 P1–P4 迁移拆分。
- 新增本 change 的 `proposal.md`、`design.md`、`specs/tide-workbench/spec.md`、`tasks.md`，确定 `workbench` 面/`NAV_ZONES`/首页四块/对象模型/兼容边界的 v1 契约。
- 目标结构：固定 5 区——**工作台 / 对话 / 知识资产 / 能力供给 / 运行协作**；新增 `/workbench` 作为默认首页；现有 slug 与路由全部保留，zones 仅作为注册表之上的呈现层（不改变布局解析链与 preset schema）。
- 工作台首页四块：**等我处理 / 正在进行 / 卡住异常 / 我的工作空间**；全部复用既有只读面（`/api/inbox`、`/api/flows/board`、`/api/fleets`、`/api/machines`、`/api/projects`、`/api/resources`、chat store/cron 投影），每个源独立降级并展示截至时间，不新建重型后端聚合接口。
- 统一对象模型：P3 扩展 `lib/object-kinds.js` 与 `/api/objects/:kind/:id` 覆盖 `project`/`session`/`task`/`flow-card`/`machine`/`resource`，目标页支持 `?focus=<kind>:<id>`，复用 `objectUrl()`，不新建第二套地址表。
- 不修改任何运行时 UI/路由/服务端/数据库；不重命名 slug/路由；不改变 pack-declared surfaces 与布局解析算法。

## Capabilities

### New Capabilities

- `tide-workbench`: 固定五区导航（`NAV_ZONES` 呈现层）、`/workbench` 默认首页与四块核心数据契约（独立降级、截至时间、不假装实时）、统一对象地址/阅读面扩展要求、默认部署无零入口工作面、与 `MOBILE_PRIMARY_SLUGS`/布局解析的兼容约束。

### Modified Capabilities

（本 change 为 P0 设计/盘点，不直接修改既有规格；P1/P2 实现时分别向 `app-navigation`、`sidebar-nav-families`、`layout-configuration`、`run-now-view` 提交 delta。）

## Impact

- 文档/规格：`docs/workbench-ia-audit.md`、`openspec/changes/redesign-tide-workbench/*`。
- 后续实现（不在本 change）：`packages/core/src/lib/surfaces.ts`（`RESERVED_SURFACES`/`NAV_ZONES`/`FACTORY_PRESETS`/`FACTORY_LANDING`）、`web/src/components/Sidebar.tsx`（zone 入口 + zone tabs，移除硬编码 `COMM_NAV_ENTRY`）、`web/src/pages/WorkbenchPage.tsx`（新增）、`web/src/lib/workbench.ts`（纯函数归一化/降级）、`web/src/App.tsx`、`web/src/components/LandingGate.tsx`、6 语 locales。
- 对象阶段：`lib/object-kinds.js`、`server/routes/objects.js`、`web/src/lib/object-links.ts`、目标页 `?focus=` 支持与共享 Inspector。
- 测试影响：`e2e/layout.spec.js`（完整 nav 顺序/数量）、`nav-persistence.spec.js`、`nav-collapse.spec.js`、`sidebar-*`、`mobile-checkpoints*`、`test/mobile-entries.test.mjs`；新增 `/workbench` 四块与单源降级 e2e、对象地址单测/读面测试。
- 兼容：所有现有 slug、`/<slug>` 路由、布局预设、landing 深链、pack-declared（knowledge/memory/zhiyu）与 desktop-only `fleet` predicate 保持不变；`blueprints` 继续只做 Studio 重定向。
- 风险：Sidebar 是所有 e2e 的公共壳，改版需先落纯函数/注册表单测，再同步 e2e 断言；工作台首页多源请求需防止一次失败拖垮整页并控制请求量（按可见/门控源启用、60s 轮询/TTL、AbortController）。
