# Design: redesign-tide-workbench

## Context

见 `docs/workbench-ia-audit.md`（逐项盘点）与 `proposal.md`（Why/What）。以下是 P0 确定的实现约束与决策，供 P1–P4 直接执行。

现状关键事实（基线 `origin/main` `5a1f722517`）：

- `packages/core/src/lib/surfaces.ts` 是唯一 surface registry：`RESERVED_SURFACES`（16 个 web 可见 + 桌面 `fleet`）、pack-declared（`knowledge`/`memory`/`zhiyu`）、`FACTORY_PRESETS`（`standard-snapshot`/`simple`）、`NAV_FAMILIES`（4 个）；`layout-configuration` 的三层解析（部署→角色→用户）按 slug 收窄后下发 `resolvedLayout`。
- `Sidebar.tsx` 按 `resolvedLayout.nav` 渲染，家族只做折叠；`COMM_NAV_ENTRY` 在客户端硬追加 `/comm`（不在注册表、不受 preset 控制）。
- 默认 landing 是 `/chat`（`FACTORY_LANDING`），`LandingGate` 消费 `resolvedLayout.landing`。
- `run-now-view` 规格已要求“此刻”跨 lane 聚合（在跑/等我/卡住，独立降级，标注截至时间），但 UI 仅在 `InboxPage` 内渲染三计数。
- `lib/object-kinds.js` + `server/routes/objects.js` + `web/src/lib/object-links.ts` 只覆盖舰队域对象；`?focus=<kind>:<id>` 只在 `FleetsPage` 支持。
- `MOBILE_PRIMARY_SLUGS = ["chat","projects","machines","inbox"]` 是 web/miniapp/native 三端底栏单一来源。

## Goals / Non-Goals

**Goals**

- 固定五区导航（工作台/对话/知识资产/能力供给/运行协作），把现有全部工作面归入稳定结构，新增能力只成为二级 tab 或对象详情。
- 新增 `/workbench` 默认首页，四块数据（等我处理/正在进行/卡住异常/我的工作空间）复用既有只读面，独立降级、可解释空态、标注截至时间。
- 修复零入口工作面与 `comm` 客户端特判；所有默认部署可见的 canonical 面都有入口。
- 为项目/会话/任务/流转卡片/机器/资源补齐统一对象地址与只读对象读面（分阶段 P3）。
- 保留所有现有 slug、路由、布局 preset、pack-declared 机制与桌面 predicate。

**Non-Goals**

- 不重写 FleetsPage/FlowBoard/ZhiyuRoom/AgentMarket 等页面内部；不改其业务状态机与写接口。
- 不新建重型后端聚合接口/新表；工作台是既有读面的客户端投影（遵循 `run-now-view` 的“不新建重型后端”约束）。
- 不重命名现有 slug、不改变 `/<slug>` 路由为嵌套路径、不改 `resolveLayout`/preset schema 字段名。
- 不改移动端底栏（v1）；后续若改必须走 `MOBILE_PRIMARY_SLUGS` 单一来源与三端 parity gate。
- 不改变 pack-declared surfaces（knowledge/memory/zhiyu）与 `documentsEnabled`/`memoryEnabled`/`zhiyuDeclared` 路由门控。

## Decisions

### D1 五区是呈现层，不是新的路由层级

`NAV_ZONES` 定义在 `@platform/core`（与 `NAV_FAMILIES` 同处 `surfaces.ts` 或相邻模块），只描述“区 → 成员 slug 顺序”。resolver 仍返回扁平的 `resolvedLayout.nav` 与 preset schema（`nav/settings/agentsTabs/landing` 不变）。

- 为什么：slug 是公开 API；stored preset、部署/角色布局、`validateLanding()` 都按 slug 工作。把区塞进 resolver 会迫使所有 preset 迁移。
- 做法：`NAV_ZONES = [{ id: "workbench", slugs: ["workbench","projects","inbox","tasks","flows"] }, { id: "chat", slugs: ["chat"] }, { id: "assets", slugs: ["knowledge","resources","memory","office"] }, { id: "capabilities", slugs: ["agents","tuning","apps","abilities","domains","product-blueprints"] }, { id: "run", slugs: ["machines","fleets","fleet","tide","channels","zhiyu","comm"] }]`。成员顺序按区定义，但渲染仍过滤 `resolvedLayout.nav`（隐藏成员不出现、不占位）；单成员区（chat）可直接入口。
- `NAV_FAMILIES` 兼容：P1 可保留导出为从 zones 派生的旧形状，或删除展示调用；不在 preset/服务端协议里引用它。
- 区默认落点：`workbench` → `/workbench`；`assets` → 本区首个可见成员（默认 `/knowledge`，受 knowledge 门控时自动落到 `/resources`）；`capabilities` → 默认 `/agents`（无市场时仍能打开素材市场空态）；`run` → 默认 `/machines`（desktop 或可配置）；`chat` → `/chat`。实现选择 **侧栏区内成员列表**（见 D7），不额外渲染内容区顶部 `ZoneTabs`，避免双份导航；点击区标题导航到本区首个可见成员，直接访问任意成员 URL 时按路由反查所在 zone 并标记活动态。

### D2 `workbench` 是新增 reserved slug；默认 landing 改为 `/workbench`

- `RESERVED_SURFACES` 增加 `{ slug: "workbench", i18nKey: "nav.workbench", testId: "nav-workbench" }`，位置在首位（区顺序由 `NAV_ZONES` 控制）。
- `FACTORY_PRESETS["standard-snapshot"].nav` 与 `simple.nav` 都把 `workbench` 放在首位；`simple` 保留现有非技术面集合（含 `chat/projects/machines/knowledge/resources/memory/agents/apps`），不把 `inbox/tasks/fleet` 放回去。
- 默认 landing：`FACTORY_LANDING`（当前 `/chat`）改为 `/workbench`。`validateLanding()` 只接受 registry nav slug，`workbench` 注册后可校验；`resolveLanding()` 若某层隐藏 `workbench`，现有“landing 必须命中本层 nav”的校验会继续回退到下一层/工厂默认；最终兜底仍为 `/chat`（P1 单测固定：预设隐藏 workbench 时不会落到不可见面）。
- `/chat` 仍是直接可访问路由；侧栏“新对话”按钮保留。

### D3 `comm` 迁入注册表，删除客户端硬追加

- `comm` 从 `Sidebar.tsx` 的 `COMM_NAV_ENTRY` 移到 `RESERVED_SURFACES`（或 pack-declared；倾向 reserved：现状是无 pack 依赖的可见面，且不应因 pack 安装状态消失）。`NAV_GLYPH_IDS` 补 `comm`，`FACTORY_PRESETS` 在 `run` 区尾部列出 `comm`；`SURFACE_SLUG_ALIASES` 无需变化。
- 为什么：只有进注册表，`resolvedLayout.nav`、角色预设隐藏/排序、`WorkbenchPanel` 与 `LayoutSection` 才能统一管理 `/comm`。
- 迁移：P1 同时更新 `e2e/layout.spec.js` 的 `ALL_NAV` 期望与相关 nav 测试；旧 `/comm` URL 不变。

### D4 工作台首页四块的数据来源与降级

四块全部客户端组装，数据契约如下（新增 `web/src/lib/workbench.ts` 纯函数 + `WorkbenchPage.tsx`）：

1. **等我处理**：`fetchInbox({ lanes: INBOX_LANES })` 的 `waiting` 桶，最多展示 5 条（按现有 `staleness` 规则新事在上、陈旧折叠提示）；每条展示标题/严重度/`consequence`/主操作（复用 `runAction` 白名单）；显示 `counts.waiting` 与失败 lane 提示。
2. **正在进行**：分来源展示，不求和——`/api/flows/board` 活跃列（复用 `flow-board` 的 `buildBoard`/列判定）、`/api/fleets` 团队摘要、`/api/inbox` `inflight` 桶、已加载的 cron 运行中任务（来自现有 WS/store 投影；未加载显示“未读取”并链接 `/tasks`）。
3. **卡住异常**：inbox failed lanes、`/api/machines` 离线/静默数、flows 阻塞/失败列、cron failed/interrupted（若已有投影）。每项标注来源与处置入口。
4. **我的工作空间**：`/api/projects` + `/api/projects/:id/overview`（取前几个项目摘要）、`/api/machines` 在线概览、`/api/resources` 最近成果（可复用 `useResourcesStore` 或只读 `fetchResources`）、chat store 最近/置顶会话。

**统一约束**：

- 每个源有 `{status: "loading"|"ready"|"empty"|"error"|"disabled", asOf, data?, error?}`；一个源失败不影响其他块；无数据与失败严格区分，不显示假 0。
- 首屏并发请求各源独立 setState；轮询复用 60s 节奏，组件卸载/路由离开用 alive 标记丢弃过期响应；依赖 pack 门控的源（knowledge/memory/zhiyu）不由工作台请求（工作台只读 inbox/flows/fleets/machines/projects/resources/chat/cron 既有面）。
- 页眉显示 `截至 HH:MM`；不使用“实时”文案。
- 空态/错误态复用 `web/src/components/ui/states-kit.tsx` 的 `EmptyState`/`ErrorState`/`SkeletonList`；不新建样式体系。

### D5 对象模型扩展分批进行

P1 工作台卡片先用现有 URL（`/projects`、`/chat/:id`、`/tasks`、`/flows`、`/machines`、`/resources`），不阻塞首页上线。P3 才扩展 `OBJECT_KINDS` 与 `/api/objects/:kind/:id`：

- 新增 kind 地址：`project` → `/projects?focus=project:<id>`；`session` → `/chat/<id>`；`task` → `/tasks?focus=task:<id>`；`flow-card` → `/flows?focus=flow-card:<id>`；`machine` → `/machines?focus=machine:<id>`；`resource` → `/resources?focus=resource:<id>`。
- 读面只读投影既有数据：`/api/projects` + overview、会话读取、cron 投影、`/api/flows/board`（或现有 card 读取）、`/api/machines`、`/api/resources/:id`。返回沿用既有权威信封 `{kind,id,summary,edges}`（`runRef` 可选，summary 由 `projectSummary` 按注册表投影）；未登记 kind 返回 404 并列出 `kinds`，对象不存在/读取失败返回 404，越权返回 403——均不伪造摘要；关联字段内部（如 runRef/edge）才使用 `status:"unavailable"` 三态。
- `web/src/lib/object-links.ts` 的 `objectUrl()` 扩展上下文参数（如 `projectId`），所有工作台/待办/搜索结果必须经它生成链接；目标页支持 `?focus=` 高亮/定位，缺失时渲染 `object-focus-missing` 同款状态。
- `OBJECT_KINDS` 的 `summary` cap 与 forbidden key 校验继续生效；不把 `credential/token/apiKey` 等带进对象声明。

### D6 零入口修复与区首页

- 在 P2 把 `product-blueprints`、`office`、`abilities`、`domains` 作为成员加入 zones；`abilities/board` 作为 `abilities` 子视图（页内入口，不新增 slug 也行）；`recruitment` 从领域方案页（`DomainsPage` 或 `DomainDetailPage`）增加上下文链接；`/boards/:line`、`/teams/directory` 保持详情/子视图链接。
- 侧栏每区展开后的成员列表必须列出该区全部可见成员；`e2e/layout.spec.js` 对默认部署可见的 canonical 面逐个断言 `nav-<slug>` 可见，`e2e/workbench-redesign.spec.js` 再钉住 `office`/`abilities`/`domains`/`product-blueprints` 与领域页 `recruitment` 入口，杜绝新的零入口。
- `blueprints` 继续退役：不加入 zones、不列入工厂 preset；`/blueprints` 仍重定向 Studio。

### D7 侧栏壳与会话区

- 展开侧栏顶部渲染 5 个区入口（图标 + 文案 + 活动态；保留折叠 rail 的 5 个图标与分隔规则），当前区下方显示本区成员子项（已选定的唯一实现，不在内容区重复渲染 `ZoneTabs`），并由 `e2e/nav-collapse.spec.js` / `e2e/app.spec.js` 固定，避免双份导航；单成员区（chat）直接作为该区入口渲染，不显示折叠按钮。
- 会话列表保留：保持在侧栏下部（现有 Workspaces 区域、项目切换器、搜索、置顶/最近分组与右键菜单语义不变）。对话区只是把会话主面板与上下文显式化，不搬走既有会话能力。
- 保留 `workbench` 定制按钮（`WorkbenchPanel`）与 Settings 按钮；`WorkbenchPanel`/`LayoutSection` 继续按 `resolvedLayout` 编辑 slug，但 UI 可按 `NAV_ZONES` 分组展示（P4 可选）。
- 命令面板已改为从 `NAV_ZONES` 分组派生（`CommandPalette.tsx`），包含 `/workbench` 与各区成员跳转；不另建一份列表。

### D8 移动端与测试约束

- v1 不改 `MOBILE_PRIMARY_SLUGS`（web/miniapp/native 三端底栏仍是 `chat/projects/machines/inbox` + More）；web 的 More drawer 渲染五区，因此移动端仍可达全部面。P4 若要换成 `workbench`，需三端同步目的地与 `mobile-entries` parity gate。
- 必改测试已同步：`e2e/layout.spec.js` canonical nav 顺序/数量、`e2e/nav-collapse.spec.js` 五区折叠、`e2e/app.spec.js` 根路由 `/workbench`、`e2e/sidebar-collapse.spec.js`、`test/mobile-entries.test.mjs`、`test/agent-comm-center-page.test.mjs`。新增：`scripts/test-workbench-redesign.mjs`（工作台纯函数/降级/五区/六类对象地址/Inspector 静态契约）、`e2e/workbench-redesign.spec.js`（四块渲染、五区与旧路由、零入口、对象 focus 缺失态）、`scripts/test-objects-route.mjs` 既有读面回归。
- 运行门：`node scripts/check-locales.mjs`（或 `npm run check:locales`）、web build/typecheck、相关 e2e；本 P0 只跑文档/openspec 校验与 `git diff --stat` 确认无运行时代码改动。

## Risks / Trade-offs

- [Sidebar 是公共壳，e2e 面广] → 先落 `NAV_ZONES` 纯函数/注册表单测，再改渲染；保留旧 URL 和 testid；一次只改导航壳，不同时重构业务页面。
- [工作台多源请求在弱网/后端慢时拖慢首屏] → 每个源独立 suspense/loading，首屏用骨架占位，不因一个源 pending 阻塞其余块；AbortController + 60s 轮询。
- [角色预设隐藏成员导致区为空] → 区入口仅在该区至少一个成员可见时渲染；空区不出现；`workbench` 被隐藏时 landing 回退 `/chat`。
- [pack 门控与后端能力偏差] → `knowledge/memory/zhiyu` 继续复用 `packSurfaceAccess`/`declared` 逻辑，不在客户端自行判断“后端是否有数据”；未启用显示解释态。
- [对象读面扩到非舰队域时数据源分散] → 只做只读投影，不改写路径；先实现六类核心对象，每类有明确来源与缺失态；无法稳定读取的 kind 推迟到后续。
