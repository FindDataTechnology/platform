# Tide 工作台现状盘点与改版蓝图（P0）

日期：2026-12-31  
基线：`origin/main` `5a1f722517`  
范围：Tide web 工作台（壹座）的导航、工作面、对象地址与首页聚合；本文件是 `openspec/changes/redesign-tide-workbench` 的勘察底稿，不改运行时代码。

## 1. 结论摘要

1. **导航已经从“少数入口”长回“功能目录”**：默认 web 导航有 16 个 registry 面（桌面加 `fleet` 为 17 个），另有客户端特判追加的 `comm`，共 17 个（桌面 18 个）；表面靠 4 个 `NAV_FAMILIES` + 6 个独立项排列。新增能力（`comm`、`tide`、`projects`、`machines`、`abilities`、`domains`、`office` 等）基本是“加一个入口/加一个路由”，没有统一的工作台结构。
2. **`run-now-view` 规格已经要求“此刻”聚合，但只落在了 Inbox 顶部三个数字**：`openspec/specs/run-now-view/spec.md` 要求一屏回答“在跑 / 等我 / 卡住”，当前 `web/src/pages/InboxPage.tsx` 只在 `/inbox` 页内渲染三个计数卡，没有工作台首页，也没有从其他面进入的入口。
3. **存在零入口工作面**：`/product-blueprints`（`BlueprintsPage`）、`/office`（`OfficeDocsPage`）、`/recruitment`（`RecruitmentPage`）在 `web/src` 内除路由外没有任何链接；`/domains` 只从 `AgentMarketPage` 单点进入，`/abilities`、`/abilities/board` 只从 `/domains` 进入。
4. **统一对象地址只覆盖 fleet 域**：`lib/object-kinds.js` 现有 8 种对象（`fleet`/`run`/`turn`/`decision`/`report`/`input-request`/`artifact`/`agent`/`deployment`，均为舰队上下文），`/api/objects/:kind/:id` 也只读舰队库。项目、会话、自动化任务、流转卡片、机器、资源等没有统一地址和 `?focus=` 落点。
5. **`comm` 不在注册表里**：`web/src/components/Sidebar.tsx` 用 `COMM_NAV_ENTRY` 在末尾硬追加 `/comm`，因此它不受布局预设、角色可见性、折叠家族管理，也不参与 `registryFor("nav")`。
6. **结论**：需要一次结构性改版——把工作台从“功能模块目录”改为“**固定 5 个区 + 对象化工作台首页**”。保留现有 slug、路由和布局解析链，新增 `workbench` 面作为默认首页，把所有现有工作面收进 5 个区的二级 tab，并补齐统一对象地址。

## 2. 当前导航面盘点

默认工厂预设 `standard-snapshot` 的实际顺序（见 `packages/core/src/lib/surfaces.ts`）：

`chat → projects → machines → inbox → tasks → knowledge → resources → memory → agents → tuning → fleets → flows → tide → fleet(desktop) → apps → channels → zhiyu`，末尾再由客户端追加 `comm`。

| # | slug / 当前中文标签 | 路由 | 页面组件 | 主要数据源 | 可见性 / 门槛 | 当前分组 | 主要问题 |
|---|---|---|---|---|---|---|---|
| 1 | `chat` 对话 | `/chat/:sessionId?` | `ChatPage` | WebSocket 会话/turns、`/api/clusters/dynamic`、chat store、资源/记忆 handoff | reserved；默认 landing | 独立项 | 默认首页是 chat，但产品已有项目/机器/待办等一等对象，首屏无法回答“今天要做什么” |
| 2 | `projects` 项目 | `/projects` | `ProjectsPage` | `/api/projects`、`/api/projects/:id/overview`、`/api/machines` | reserved；`standard-snapshot` + `simple` | 独立项 | 项目聚合了 sessions/collections/tasks/cards/pendingSignOff，但只在项目页出现，未进入统一工作台 |
| 3 | `machines` 机器 | `/machines` | `MachinesPage` | `/api/machines`、`/api/mp/bindcode`、desired/history/workspace | reserved；`standard-snapshot` + `simple` | 独立项 | 2026-12 被提为顶层一等对象；与 workbench 的运行态摘要未连接 |
| 4 | `inbox` 待办 | `/inbox` | `InboxPage` | `/api/inbox?lanes=...`（9 条 lane） | reserved；仅 `standard-snapshot`（`simple` 不含） | 独立项 | 已是跨 lane 聚合读面，但“此刻”只作为页内三个计数，不是首页 |
| 5 | `tasks` 自动化 | `/tasks` | `TasksPage` | WS `cron_*` 事件/命令、`/api/fleets`（目标切换） | reserved；仅 `standard-snapshot`（`simple` 隐藏） | 独立项 | 运行/失败任务没有进入“在跑/卡住”总览 |
| 6 | `knowledge` 资料库 | `/knowledge` | `DocumentsPage` | 资料库 API、`/api/library/semantic-rung`、`/api/config` | pack-declared（owner `knowledge`）；路由受 `packSurfaceAccess(..., documentsEnabled)` 门控 | family `knowledge` | 与成果/记忆并列在同族，但没有资产中心首页 |
| 7 | `resources` 成果 | `/resources` | `ResourcesPage` | `useResourcesStore`（`/api/resources` + `resources_changed` WS） | reserved；`standard-snapshot` + `simple` | family `knowledge` | 产物未进入工作台“最近产出” |
| 8 | `memory` 记忆 | `/memory` | `MemoryPage` | 记忆 API（entries/tiers/tags 等） | pack-declared（owner `memory`）；路由受 `packSurfaceAccess(..., memoryEnabled)` 门控 | family `knowledge` | 与资料库/成果同族，但缺统一资产入口 |
| 9 | `agents` 智能体市场 | `/agents`（tabs：`agents/tools/skills/plugins/mine`） | `AgentMarketPage` | `/api/catalog`、`/api/mypacks/*`、`/api/fleets/by-source` 等 | reserved；`standard-snapshot` + `simple` | family `build` | 规格写“素材市场”，当前 zh-CN 文案是“智能体市场”，命名口径不一致 |
| 10 | `tuning` 调优 | `/tuning` | `TuningPage` | 技能候选审核、人格修订组件 | reserved；`standard-snapshot` | family `build` | 与市场同族；无能力供给中心的索引 |
| 11 | `fleets` 智能体团队 | `/fleets`、`/fleets/:fleetId`、`/fleets/:fleetId/console`、`/teams/directory` | `FleetsPage` / `FleetConsolePage` / `TeamDirectoryPage` | `/api/fleets`、`/api/clusters/mine`、`/api/fleets/:id/cockpit`、团队卡片、决策等 | reserved；`standard-snapshot` | family `run` | 2903 行巨型面；团队目录是子视图，缺运行总览入口 |
| 12 | `flows` 流转 | `/flows` | `FlowBoardPage` | `/api/flows/board`、cards acceptance/dispatch/return/attempts/comments/transcript、`/api/projects/:id/overview` | reserved；`standard-snapshot` | family `run` | 有“待验收/阻塞”等工作状态，未进入工作台“等我/卡住” |
| 13 | `tide` 潮汐 | `/tide` | `TideBoardPage` | 可配置的 facet tide ledger endpoint；未接入时诚实显示“未接入” | reserved；`standard-snapshot` | family `run` | 与 flows/tasks 同为任务视图，三者关系在导航上不清楚 |
| 14 | `fleet` 本机运行时 | `/fleet` | `FleetPage` | `/api/wanxing/fleet/catalog`、`deployments`、`live` | reserved；`desktopOnly`，浏览器渲染时过滤 | family `run`（仅桌面） | 桌面专有，保持 predicate；workbench shell 需要继续识别 `IS_DESKTOP` |
| 15 | `apps` 应用 | `/apps` | `AppCenterPage` | `/api/apps`、`/api/catalog`、`/api/connections`、`/api/apps/:id/connect` | reserved；`standard-snapshot` + `simple` | family `access` | 应用/连接入口与“能力供给”其他面分散 |
| 16 | `channels` 渠道 | `/channels` | `BotsPage` | `/api/zhiyu-im-bridge/bots/*`（含回调/outbox） | reserved；`standard-snapshot` | family `access` | 渠道是对外沟通面，与智语/交流中心同属协作，却分在 access/独立 |
| 17 | `zhiyu` 智语 | `/zhiyu`、`/zhiyu/:roomId`、`/meetings/:meetingId` | `ZhiyuPage` / `ZhiyuRoomPage` / `MeetingRoomPage` | `/api/zhiyu/rooms`、invites、notifications、room SSE、decision dispatch 等 | pack-declared（owner `zhiyu`）；路由受 `zhiyuDeclared` 门控；访客 `/zhiyu/embed/*`、`/zhiyu/join/*` 始终挂载 | family `access` | 房间/会议与渠道/交流中心缺少统一协作入口 |
| 18 | `comm` 交流中心 | `/comm` | `CommCenterPage` | `/api/agent-messages`、`/api/agent-messages/:id` | **不在注册表**；`Sidebar.tsx` 客户端硬追加，永不进入布局解析 | 无 | 绕开 `RESERVED_SURFACES`/`FACTORY_PRESETS`/`NAV_FAMILIES`；不能随角色预设隐藏或排序 |
| — | `blueprints` 蓝图构造间 | `/blueprints` → `StudioRouteRedirect` | 已退役，重定向 facet Studio | — | slug 保留供深链/旧预设；不列入工厂 nav | — | 注意：`/product-blueprints` 是另一个 `BlueprintsPage` 故事看板，两者命名易混 |

### 2.1 非导航但已挂载的工作面

| 路由 | 页面 | 当前入口状态 | 建议归属 |
|---|---|---|---|
| `/domains`、`/domains/:id` | `DomainsPage` / `DomainDetailPage` | 仅 `AgentMarketPage` 跳到 `/domains` | 能力供给 → 领域方案 |
| `/abilities`、`/abilities/board` | `AbilityCatalogPage` / `AbilityPortfolioBoardPage` | 仅 `/domains` 内跳转 | 能力供给 → 能力目录 / 能力组合看板 |
| `/product-blueprints` | `BlueprintsPage` | **零入口**（仅路由） | 能力供给 → 产品蓝图 |
| `/office` | `OfficeDocsPage` | **零入口**（仅路由） | 知识资产 → Office 文档 |
| `/recruitment` | `RecruitmentPage` | **零入口**（仅路由；数据面部分未接线） | 能力供给 → 领域方案内页（从领域方案卡片进入，不占一级入口） |
| `/boards/:line` | `BoardsPage` | `TeamsOverviewBoard`、landing 配置、应用卡片可进 | 运行协作 → 线路看板（对象/详情链接，不占一级入口） |
| `/teams/directory` | `TeamDirectoryPage` | `FleetsPage` 内视图切换 | 运行协作 → 智能体团队 / 团队目录子视图 |
| `/agents/:packId` | `AgentPackDetailPage` | 市场卡片/深链 | 详情页，保留深链 |
| `/fleets/:fleetId`、`/fleets/:fleetId/console` | `FleetsPage` / `FleetConsolePage` | 团队列表/深链 | 详情页，保留深链 |
| `/zhiyu/:roomId`、`/meetings/:meetingId` | `ZhiyuRoomPage` / `MeetingRoomPage` | 智语列表/深链 | 详情页，保留深链 |
| `/share/:token`、`/login`、`/legal/*` | `SharePage` / `LoginPage` / `LegalPage` | 公共/免登录路由 | 不进入工作台导航 |
| `/trace/:turnId`、`/external/:appId` | `TracePage` / `EmbeddedServicePages` | 深链/嵌入 | 不进入工作台导航 |
| `/settings/*`、`/settings/presets`、`/settings/packs`、`/settings/websearch` | 设置弹窗/管理面 | 设置按钮/深链 | 保持设置模态，不占工作区 tab |

## 3. 诊断结论

### 3.1 导航是“增长式”的，而不是“稳定结构 + 可扩展成员”

最近新增的能力基本都按“新增一个 nav slug / 路由”落位：`projects`、`machines` 被提成顶层；`tide` 进 `run`；`comm` 甚至绕开注册表在客户端硬追加；`/office`、`/product-blueprints`、`/recruitment` 直接成为零入口。结果是每加一个能力，侧栏就多一个入口或一个家族，用户需要重新记忆位置。

### 3.2 工作台首页缺位，“此刻”规格未真正兑现

`openspec/specs/run-now-view/spec.md` 要求跨 lane 的“此刻”聚合视图（在跑 / 等我 / 卡住，单源失败独立降级，标注截至时间）。实际只在 `/inbox` 页内渲染三个数字卡；没有 `/workbench` 首页，没有跨面入口，也没有项目/机器/最近产出的上下文。

### 3.3 对象模型只覆盖舰队域

`lib/object-kinds.js` 的 8 类对象全部面向 `fleet` 上下文；`web/src/lib/object-links.ts` 的 `objectUrl()` 对非舰队对象返回 `null`。工作台上的项目、会话、任务、流转卡片、机器、资源都没有统一 `?focus=` 落点，无法做“点卡片 → 右侧 Inspector → 查看关联对象”的统一体验。

### 3.4 家族/独立项混排 + 客户端特判

`NAV_FAMILIES` 只支持一层分组；独立项与家族穿插；`comm` 由 `Sidebar.tsx` 的 `COMM_NAV_ENTRY` 追加，既不在 `RESOLVED_SURFACES` 也不受 preset 控制。继续在上面加功能会继续复制特判。

### 3.5 现有测试和兼容约束

- `e2e/layout.spec.js` 断言了完整 `ALL_NAV` 顺序（含 `tide`、`machines` 顶层等）。
- `e2e/nav-persistence.spec.js`、`nav-collapse.spec.js`、`sidebar-*`、`mobile-checkpoints*`、`test/mobile-entries.test.mjs` 依赖现有 slug/testid。
- `packages/core/src/lib/surfaces.ts` 的 slug 是公开 API；布局 preset、角色/部署/用户三层解析链和 `validateLanding()` 都按 slug 工作。
- 结论：改版应**保留所有现有 slug 和路由**，只新增 `workbench` 与呈现层 `NAV_ZONES`；不重命名、不搬路由。

## 4. 目标信息架构

### 4.1 总原则

- **固定 5 个区**：工作台 / 对话 / 知识资产 / 能力供给 / 运行协作。区的数量固定，新增功能只能成为某区的二级 tab 或对象详情，不再新增一级入口。
- **区是呈现层**：沿用 `NAV_FAMILIES` 的思路新增 `NAV_ZONES`（`@platform/core` 单一来源），不改变 resolver、preset schema、slug 路由语义；`NAV_FAMILIES` 退役或从 zones 派生。
- **保留现有路由**：除新增 `/workbench` 外，`/chat`、`/projects`、`/inbox`、`/knowledge`、`/agents`、`/fleets` 等全部保持原 URL 与深链；zone tabs 只是同一 slug 的入口重组。
- **默认首页**：新增 `workbench` reserved slug；工厂预设与 `simple` 预设加入 `workbench`；默认 landing 改为 `/workbench`（若某预设隐藏 `workbench`，沿用现有 `resolveLanding` 回退到合法面，最终 `/chat`）。
- **侧栏结构**：左侧只渲染 5 个区 + 设置/工作台布局入口；当前区的内容顶部渲染 `ZoneTabs`（该区可见成员 tab）。会话列表保留在侧栏下部，或作为对话区的上下文栏，避免丢失现有会话切换能力。
- **移动端**：`MOBILE_PRIMARY_SLUGS` 仍是三端单一来源；v1 不改三端底栏（web 仍渲染 `chat/projects/machines/inbox` 快捷入口），后续若将底栏换成 `workbench`，必须三端同时支持并由 parity gate 证明。

### 4.2 五区与成员归并

| 区 | 区标识 | 默认落点 | 成员 tabs（slug → 路由不变） | 说明 |
|---|---|---|---|---|
| **工作台** | `workbench` | `/workbench`（新） | `workbench` 此刻（`/workbench`）、`projects` 项目（`/projects`）、`inbox` 待办（`/inbox`）、`tasks` 自动化（`/tasks`）、`flows` 流转（`/flows`） | 个人工作编排：此刻 + 项目/待办/自动化/流转 |
| **对话** | `chat` | `/chat` | `chat` 对话（`/chat/:sessionId?`） | 单面，不设二级 tabs；保留会话列表、项目/工作区上下文和右侧资源/记忆 |
| **知识资产** | `assets` | `/knowledge`（首个可见成员） | `knowledge` 资料库、`resources` 成果、`memory` 记忆、`office` Office 文档 | 所有“我的资料/产出/记忆/文档”类资产 |
| **能力供给** | `capabilities` | `/agents`（首个可见成员） | `agents` 智能体市场、`tuning` 调优、`apps` 应用与连接、`abilities` 能力目录（`/abilities`、`/abilities/board` 子视图）、`domains` 领域方案、`product-blueprints` 产品蓝图 | 获取/配置/浏览能力；`/recruitment` 作为领域方案内页 |
| **运行协作** | `run` | `/machines`（首个可见成员） | `machines` 机器、`fleets` 智能体团队（含 `/teams/directory` 子视图）、`fleet` 本机运行时（桌面限定）、`tide` 潮汐、`channels` 渠道、`zhiyu` 智语、`comm` 交流中心 | 组织、设备、运行时、任务视图与对外协作 |

不在五区 tab 内的既有面：

- `blueprints` 保持退役 slug（不渲染入口，`/blueprints` 继续重定向 facet Studio）。
- `/boards/:line` 作为线路看板详情链接（团队/应用卡片/landing 配置进入），不占 tab。
- `settings/*` 仍是设置模态（`status`/`storage` 含诊断/备份）。
- `/trace/:turnId`、`/external/:appId`、`/share/:token`、`/login`、`/legal/*` 保留深链/公共路由。

### 4.3 零入口修复

- `workbench` 首页与各区 index 页必须列出本区全部成员；任何**默认部署可见**的 canonical 工作面不得只靠手输 URL 到达。
- 归位后必须能从入口到达：`product-blueprints`（能力供给 tab）、`office`（知识资产 tab）、`abilities`/`abilities/board`（能力目录及其子视图）、`domains`（能力供给 tab）、`recruitment`（领域方案内页链接）。
- `comm` 从 `Sidebar.tsx` 硬编码迁入注册表（reserved 或 pack-declared，倾向 reserved，保持现有无 pack 依赖部署可见），纳入布局解析与 `NAV_ZONES` 映射。

## 5. 工作台首页数据契约（`/workbench`）

首页只有四块核心数据，全部复用既有只读面，**不新建重型后端聚合接口**（遵循 `run-now-view` 规格）。每块独立 loading / error / empty / ready 状态，并展示数据截至时间（如 `截至 HH:MM`），不得用“实时”措辞。

| 块 | 标题 | 数据来源（各自独立） | 展示 | 失败/降级 |
|---|---|---|---|---|
| 1 | **等我处理** | `/api/inbox?lanes=...` 的 `waiting` 桶（复用 `@platform/core` `fetchInbox/itemsInBucket/runAction`） | 最多 N 条待办卡：标题、严重度、`consequence`、主操作（直接走 server 返回的 action endpoint） | lane 失败显式展示失败 lane；不把未读出显示为 0；空态解释“没有等你处理的事” |
| 2 | **正在进行** | ① `/api/flows/board` 活跃卡片；② `/api/fleets` 运行中团队摘要；③ `/api/inbox` 的 `inflight` 桶；④ 若 WS 已加载 cron 投影，显示运行中自动化任务 | 分来源小列表/计数，不把多来源数字直接相加；每条可点进原面 | 每个来源独立 `unknown`/error 小态；一个源失败不影响其余源 |
| 3 | **卡住 / 异常** | ① inbox 失败 lane；② `/api/machines` 离线/静默机器；③ flows 的阻塞/失败列；④ 若可用，cron 失败/中断任务 | 每项一行，标明来源与下一步链接 | 任一源失败只标该源“读不到”，不伪造 0 |
| 4 | **我的工作空间** | ① `/api/projects` + `/api/projects/:id/overview`（项目卡）；② `/api/machines` 概览；③ `useResourcesStore`/`/api/resources` 最近成果；④ chat store 最近会话/置顶会话 | 项目/机器/最近产出/近期对话四组紧凑卡，点击进入对应对象 | 四组各自独立降级；无项目/无产出给出解释性空态 |

补充约束：

- 只调用当前用户可见/有权限的源；受 pack 门控的（knowledge/resources/memory/zhiyu）若配置关闭则不发请求，显示未启用。
- 复用 `runAction` 的 same-origin `/api/...` 与 server-returned action 白名单守卫；工作台不新增写路径。
- 轮询/缓存复用现有节奏（inbox 60s、fleets now 60s TTL），不假装实时。
- `workbench` 页是 `workbench` 面本身；`inbox` 等成员 tab 被 preset 隐藏时，首页摘要仍可按权限读取/展示，但完整列表只通过对应 tab 或原路由进入（需要在实现 change 中明确并在测试中固定）。

## 6. 统一对象模型与地址

以 `lib/object-kinds.js` 为唯一地址权威（`object-lens-foundation` 既有规则），不新增第二套类型表。P1 先让工作台卡片链接既有 URL；P2 起扩展以下对象类型并让 `/api/objects/:kind/:id` + `?focus=<kind>:<id>` 真正可读：

| 对象 kind | 地址 | 读面来源（只读投影） | 首批 |
|---|---|---|---|
| `project` | `/projects?focus=project:<id>` | `/api/projects` + overview | 是 |
| `session` | `/chat/<id>` | 会话列表/历史读取 | 是 |
| `task` | `/tasks?focus=task:<id>` | cron 任务投影 | 是 |
| `flow-card` | `/flows?focus=flow-card:<id>` | `/api/flows/board` / card transcript | 是 |
| `machine` | `/machines?focus=machine:<id>` | `/api/machines` | 是 |
| `resource` | `/resources?focus=resource:<id>` | `/api/resources/:id` | 是 |
| `room` | `/zhiyu/<id>` | `/api/zhiyu/rooms/:id` | 否（后续） |
| `fleet` / `decision` / `input-request` / `artifact` 等 | 保持现状 | 现有 `/api/objects` 舰队读面 | — |

`/api/objects/:kind/:id` 返回沿用现有信封 `{kind,id,label,status,raw,edges}`；未登记 kind fail-closed；目标对象不存在返回 `unavailable` 而非伪造；只读、不新增表、不执行写动作。目标页必须支持 `?focus=` 高亮/定位，对象缺失时渲染与 `FleetsPage` 同款的 `object-focus-missing` 显式状态。

## 7. 迁移拆分（后续 change，不在 P0 改代码）

### P1 壳层 + 工作台首页

- `packages/core/src/lib/surfaces.ts`：`RESERVED_SURFACES` 增 `workbench`；新增 `NAV_ZONES`（5 区及成员表）；`FACTORY_PRESETS.standard-snapshot`/`simple` 增 `workbench`；默认 landing 改 `/workbench`（保留 `/chat` 回退）；ui glyph `NAV_GLYPH_IDS.workbench`；`COMM_NAV_ENTRY` 迁入注册表。
- `web/src/components/Sidebar.tsx`：渲染 5 区入口 + 当前区子 tab；保留会话列表、设置/工作台定制、折叠轨；移除 flat nav/硬编码 `COMM_NAV_ENTRY`。
- 新增 `WorkbenchPage`（`/workbench`）+ `ZoneTabs`；拆出 `web/src/lib/workbench.ts` 纯函数做四块数据归一化与降级（可单测）。
- `App.tsx` 路由：新增 `/workbench`，原路由全部保留；`LandingGate` 默认与回退测试。
- 6 语 i18n；更新 `e2e/layout.spec.js`、`e2e/nav-persistence.spec.js`、`e2e/sidebar-*`、`nav-collapse`、`e2e/mobile-checkpoints*`、`test/mobile-entries.test.mjs` 等 nav 断言；补 `/workbench` 四块与单源失败 e2e。
- 验收：`/workbench` 首屏可见四块；每个源失败只影响自身；无数据不显示假 0；旧 URL 全部直达；布局预设/角色隐藏仍然生效；`fleet` 在浏览器仍被过滤。

### P2 归属收口与零入口修复

- 把 `comm` 纳入注册表/布局；增加 `abilities`、`domains`、`product-blueprints`、`office` 的 zone tab 或区 index 入口；`recruitment` 从领域方案进入；`/boards/:line`、`/teams/directory` 保留为详情/子视图。
- 各区 index/`ZoneTabs` 渲染本区可见成员；任何隐藏 slug 不出现占位行。
- 补路由/入口测试；更新 `app-navigation`、`sidebar-nav-families`、`layout-configuration` delta 规格并归档 P1/P2。

### P3 对象地址与 Inspector

- 扩展 `lib/object-kinds.js` 与 `server/routes/objects.js`：`project`/`session`/`task`/`flow-card`/`machine`/`resource`；各目标页支持 `?focus=`；新增共享对象 Inspector（只读摘要 + edges）。
- 复用 `objectUrl()` 生成工作台卡片/待办卡/搜索结果链接，禁止手写 `?focus=` 字符串；缺失对象显式 unavailable。
- 验收：六类对象 `objectUrl` 往返 + `/api/objects` 读面 + 目标页高亮/缺失态 e2e；未知 kind fail-closed。

### P4 移动端与清理

- 视需要将 `MOBILE_PRIMARY_SLUGS` 调整为含 `workbench`，同步 web/miniapp/native 三端目的地表与 parity gate。
- 移除退役的 `NAV_FAMILIES` 展示逻辑/旧 flat nav 测试断言（保留兼容导出必要时）；`blueprints` 退役 slug 继续只做重定向。
- 同步 `docs/`、规格归档记录与验收证据。

## 8. 不在本期（P0）范围

- 不修改任何运行时 UI/路由/服务端代码；不改数据库/读面；不迁移或重写 FleetsPage/FlowBoard/ZhiyuRoom 等巨型页面内部。
- 不重命名现有 slug、不改变 `/<slug>` 路由规则、不改三层布局解析算法与 preset schema 字段名。
- 不删除任何现有旧路由/别名；不改变 pack-declared surfaces 机制（`knowledge`/`memory`/`zhiyu` 继续由 pack 声明与后端门控）。
- 不在本 change 内实现工作台首页聚合接口；不引入第二套“时刻”数据源。
