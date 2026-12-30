# Delta for tide-workbench

## ADDED Requirements

### Requirement: 工作台 SHALL 使用固定五区呈现层

Tide web 导航 SHALL 在 `@platform/core` 以 `NAV_ZONES` 作为单一来源，按 工作台 / 对话 / 知识资产 / 能力供给 / 运行协作 的顺序渲染五个固定区。区 SHALL 是注册表之上的呈现元数据，不改变 resolver、preset schema、`/<slug>` 路由或三层布局解析。区入口仅在某成员在 `resolvedLayout.nav` 中可见时渲染；隐藏成员不出现占位行。多成员区在侧栏渲染区标题、折叠控件与缩进的成员列表；单成员区（chat）渲染为该区的直接入口，不显示折叠控件。既有 slug 与路由保持不变，仅新增 `workbench` 面（`/workbench`）。

#### Scenario: 五区渲染且成员来自 resolvedLayout
- **GIVEN** 工厂预设解析出的 `resolvedLayout.nav` 包含全部默认成员（浏览器环境，`fleet` 被 desktopOnly 过滤）
- **WHEN** 侧栏五区渲染
- **THEN** 只渲染 工作台 / 对话 / 知识资产 / 能力供给 / 运行协作 五个区入口，顺序与 `NAV_ZONES` 一致
- **AND** 每个区只展示该区在 `resolvedLayout.nav` 中仍然可见的成员，不出现被隐藏成员的占位项

#### Scenario: 隐藏成员不生成空区
- **GIVEN** 当前用户布局隐藏了 `knowledge`、`resources`、`memory`、`office`
- **WHEN** 工作台导航渲染
- **THEN** 知识资产区入口 SHALL NOT 渲染
- **AND** 其他四区不受影响

#### Scenario: 旧路由与深链保持可达
- **WHEN** 用户直接访问 `/chat`、`/projects`、`/inbox`、`/knowledge`、`/agents`、`/fleets`、`/machines`、`/channels`、`/zhiyu`、`/comm` 等任一既有路由
- **THEN** 该路由 SHALL 继续渲染原页面并标记其所在区与活动成员
- **AND** 不因归并到五区而要求重命名 URL

### Requirement: 工作台 SHALL 提供 `/workbench` 默认首页

系统 SHALL 提供新的 reserved nav surface `workbench`（路由 `/workbench`），加入两个工厂预设并作为默认 landing；当某层布局隐藏 `workbench` 时沿用既有 landing 校验回退，最终兜底 `/chat`。首页 SHALL 渲染四块核心数据：等我处理、正在进行、卡住异常、我的工作空间；每块独立处于 loading / ready / empty / error / disabled 状态；任一源失败 MUST NOT 拖垮其他块或把读不到显示为 0。

#### Scenario: 首屏四块可见
- **GIVEN** 一个默认布局且各既有只读面可用的已登录用户
- **WHEN** 打开 `/workbench`
- **THEN** 页面依次渲染 等我处理 / 正在进行 / 卡住异常 / 我的工作空间 四块
- **AND** 首页显示“截至 HH:MM”类型的截至时间，不使用“实时”措辞

#### Scenario: 单源失败不拖垮整页
- **GIVEN** `/api/fleets` 请求失败或超时，但 `/api/inbox`、`/api/projects`、`/api/machines` 可读
- **WHEN** 工作台首页渲染完成
- **THEN** 依赖 `/api/fleets` 的“正在进行”来源项标记为不可读/未知
- **AND** 等我处理、卡住异常中其他来源与我的工作空间仍正常显示
- **AND** 整页不进入全局错误态，也不把失败的源显示为 0

#### Scenario: 空数据与读取失败可区分
- **GIVEN** 用户没有任何待办、项目或成果，且所有源都成功返回空集合
- **WHEN** 工作台首页渲染
- **THEN** 各空块显示解释性空态，而不是错误态或假数据
- **AND** 若某源返回错误，则对应块显示错误/重试入口，不显示为空态

#### Scenario: 隐藏 workbench 时 landing 回退
- **GIVEN** 当前用户布局 preset 的 `nav` 不包含 `workbench`
- **WHEN** 默认 landing 解析执行
- **THEN** 不得把用户送到未渲染的 `/workbench`
- **AND** landing 按既有 `resolveLanding` 规则回退到下一合法声明或 `/chat`

### Requirement: 工作台首页 SHALL 复用既有读面且不新增写路径

工作台首页四块数据 MUST 只来自既有只读面与现成客户端投影：`/api/inbox`、`/api/flows/board`、`/api/fleets`、`/api/machines`、`/api/projects`（含 overview）、`/api/resources`、chat store 会话列表、已加载 cron WS 投影。系统 MUST NOT 为首页新建重型后端聚合接口、表或写路径；动作只能使用 inbox envelope 返回的 same-origin endpoint。

#### Scenario: 等我处理动作走既有信封
- **WHEN** 用户在工作台首页点击某条待办的主操作
- **THEN** 前端仅调用该条 `InboxItem.actions` 中由服务器返回的 endpoint/method
- **AND** 不在工作台硬编码任何 lane 的审批/驳回写路径

#### Scenario: 未加载的 cron 投影如实显示
- **GIVEN** 当前页面未收到 cron WS 投影
- **WHEN** 正在进行/卡住异常块渲染自动化部分
- **THEN** 该部分显示“未读取”并链接到 `/tasks`，不得伪造运行中/失败数量

#### Scenario: pack 门控关闭时不发请求
- **GIVEN** 部署配置关闭了文档或记忆能力
- **WHEN** 工作台首页加载
- **THEN** 对应来源不发出请求，并显示未启用/不可用解释态
- **AND** 其他来源仍正常加载

### Requirement: 零入口工作面 SHALL 纳入导航或区入口

`comm` SHALL 从 `Sidebar.tsx` 客户端硬编码迁入统一 surface registry 并纳入 `NAV_ZONES` 运行协作区；`product-blueprints`、`office`、`abilities`、`domains` SHALL 作为对应区成员在侧栏区成员列表可见；`recruitment` SHALL 可从领域方案页面进入。`blueprints` 保持退役仅重定向 Studio；详情路由、公共路由与设置模态保持现状。

#### Scenario: comm 受布局预设控制
- **GIVEN** 某角色布局 preset 的 `nav` 隐藏 `comm`
- **WHEN** 侧栏运行协作区渲染
- **THEN** `/comm` 不再出现在导航中
- **AND** 直接访问 `/comm` 路由仍可打开页面
- **AND** 不存在第二份客户端硬编码的 `/comm` 入口

#### Scenario: 零入口修复清单可达
- **WHEN** 用户打开能力供给区与知识资产区的成员入口
- **THEN** 可从 UI 进入 `product-blueprints`、`office`、`abilities`、`domains`
- **AND** `recruitment` 可从领域方案页面的链接进入
- **AND** 上述页面不再只能通过手输 URL 到达

### Requirement: 统一对象地址 SHALL 覆盖核心工作对象

P3 实现 SHALL 在唯一权威 `lib/object-kinds.js` 登记 `project`、`session`、`task`、`flow-card`、`machine`、`resource` 六类对象，并扩展只读 `GET /api/objects/:kind/:id`、目标页 `?focus=<kind>:<id>` 支持与只读共享对象 Inspector（经同一读面展示 summary 与 edges）。地址 MUST 由 `objectUrl()` 生成；未知 kind MUST 返回 404 并列出 `kinds`，对象不存在/读取失败 MUST 返回 404 不伪造摘要，越权 MUST 返回 403；响应沿用既有权威信封 `{kind,id,summary,edges}`（`runRef` 可选），仅关联字段内部使用 `unavailable` 三态；不得新增第二套类型表或对象写路径。

#### Scenario: 核心对象地址往返
- **WHEN** 对六类对象调用 `objectUrl(kind, id, ctx)` 并打开返回地址
- **THEN** 每类返回非空合法站内地址
- **AND** 目标页解析 `?focus=<kind>:<id>` 并定位到对应对象
- **AND** 未知 kind 的 `objectUrl()` 返回 null，对应 `/api/objects` 读取显式失败

#### Scenario: 对象不存在显式降级
- **GIVEN** `?focus=project:<不存在的 id>`
- **WHEN** 目标页读取 `/api/objects/project/<id>`
- **THEN** 读面返回 HTTP 404 `{error:"object not found",kind,id}`，不伪造对象摘要
- **AND** 目标页渲染 `object-focus-missing` 缺失态而非空白或崩溃

#### Scenario: 对象存在时只读 Inspector 展示共享投影
- **WHEN** 目标页 `?focus=<kind>:<id>` 指向一个存在且当前用户可见的对象
- **THEN** 页面经 `GET /api/objects/:kind/:id` 渲染 `object-inspector`，字段来自 `summary`、边来自 `edges`（不另挑字段子集）
- **AND** 读面失败或返回 404 时显式降级，不显示伪造摘要

### Requirement: 改版 SHALL 保持布局、pack 与移动端兼容

新增 `workbench` 与 `NAV_ZONES` SHALL 保持三层布局解析链与 preset 字段名不变；`knowledge`/`memory`/`zhiyu` 的 pack-declared 声明及路由门控、`fleet` 的桌面 predicate 保持不变。v1 MUST NOT 修改 `MOBILE_PRIMARY_SLUGS`；后续若调整三端底栏，SHALL 通过 `@platform/core` 单一来源同步 web/miniapp/native 并由 parity gate 验证。

#### Scenario: pack 门控在区 tab 中保持生效
- **GIVEN** 部署关闭文档能力且未安装 knowledge pack
- **WHEN** 侧栏五区渲染
- **THEN** `knowledge` 不出现在知识资产区，直接访问 `/knowledge` 按既有规则重定向
- **AND** `resources`（仍可见时）仍可进入，区默认落点回退到本区首个可见成员

#### Scenario: desktop-only fleet 不被区结构破坏
- **GIVEN** 浏览器环境且工厂预设列出 `fleet`
- **WHEN** 运行协作区渲染
- **THEN** `fleet` 仍被 `desktopOnly` predicate 过滤，不出现占位项
- **AND** 桌面壳中 `fleet` 正常显示在运行协作区

#### Scenario: 移动端底栏单一来源不被悄悄改动
- **WHEN** 运行 `test/mobile-entries.test.mjs` 与移动端 parity gate
- **THEN** `MOBILE_PRIMARY_SLUGS` 仍来自 `@platform/core` 单一定义
- **AND** 若未在 web/miniapp/native 同时实现 `workbench` 目的地，底栏不得单方面加入 `workbench`
