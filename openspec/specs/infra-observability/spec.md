# infra-observability Specification

## Purpose
用户指出知库、永忆、RBAC、MCP、Skills、Packs 已是平台基础设施层，在 Facet 里「应该有很好的观察和管理」， 并且「我必须要看到这些，才能确信 agent 也能看到这些」。现状是六层各有读面但没有统一观测： 人类无法一处确认状态，未配置/空/读不到混在一起，MCP 目录缺工具快照时还会显示 0，Agent 也无法直接读取同一份事实。

## Requirements

### Requirement: 六层基础设施聚合快照

Facet MUST 提供 `GET /api/infra/overview` 返回 schemaVersion=2 的 JSON 快照，包含按固定顺序
`knowledge,memory,rbac,mcp,skills,packs` 的六层；每层 MUST 有 `status`（`ok|degraded|unconfigured|unavailable`）、
`summary[]`、`agent`、`human.links[]`、`sources[]`、`gaps[]`、`details`；顶层 MUST 有 `viewer`、`links.{json,markdown}` 与
`summary.{total,ok,degraded,unconfigured,unavailable,agent}`。
读不到的数据源 MUST 以 `value:null` 与具名 gap 表达，不得伪造 0 或空列表。

#### Scenario: 六层状态可读且不伪造

- **WHEN** 本地 loopback 以临时数据根启动（含 3 个已安装 pack、知库 fixture、平台永忆服务未启动）并请求 `/api/infra/overview`
- **THEN** 返回 6 层；knowledge/rbac/mcp/skills/packs 为 ok，memory 为 unavailable 且 summary 第一项 value 为 null、gaps 含 `memory_read_unavailable`；MCP 层 summary 的「当前可见服务」为 43、pack 允许工具为 36

#### Scenario: 缺失工具快照不显示 0

- **WHEN** MCP 目录条目的 `numTools=0` 且未携带 `toolList`
- **THEN** 该服务归一化后的 `toolCount` 为 null，页面工具列显示「未携带」，summary 工具面显示「—/未携带工具快照」

### Requirement: 同源 Markdown 与人类页面一致

`GET /api/infra/overview.md` MUST 由与 JSON 同一个 overview 对象渲染，包含 `# Facet Infrastructure Snapshot`、
`## Agent-visible summary`、每层 Summary / Agent sees / Sources / Gaps 与已安装 pack 列表。
`#/infra` 页面 MUST 消费 `/api/infra/overview`，并提供「复制 Agent JSON」与「Agent Markdown」预览/复制。

#### Scenario: 人类复制与 Agent 读取同源

- **WHEN** 在 `#/infra` 点击「复制 Agent JSON」与「Agent Markdown」并打开预览
- **THEN** JSON 复制的是页面同一个 overview 对象；Markdown 预览以 `# Facet Infrastructure Snapshot` 开头并包含六层摘要与 packs；页面同时展示 `/api/infra/overview` 与 `/api/infra/overview.md` 可点击地址

### Requirement: Agent 视角逐层可见

每层 MUST 提供 `agent` 区块（headline/scopes/tools/rows/notes），页面右侧 MUST 展示「Agent 看到的是什么」。
RBAC MUST 将不在资源目录中的显式策略列入 directPolicies 并展示；MCP MUST 展示 pack 绑定 → allowTools 允许集；
Skills MUST 保留目录/pack/平台 provenance；Packs MUST 展示角色、skills、MCP allowTools 与看板计数。

#### Scenario: RBAC 投影与显式策略

- **WHEN** RBAC 存在 `agent:acp-chat` 的 2 条 fs 显式策略
- **THEN** RBAC 层显示生效策略 2 条、Agent 默认档 deny、Agent 投影列出 `agent:acp-chat` 的两条 directPolicies（资源/动作/effect/mode）与最近裁决表；目录投影允许动作为 0 时如实展示

#### Scenario: MCP pack 允许集

- **WHEN** 已安装 pack 声明 MCP 绑定与 allowTools
- **THEN** MCP 层服务表在绑定列显示 pack 名与 allowTools，右侧 Agent 卡列出绑定的服务集合与全部允许工具（超过 12 个时提示剩余数量并指向 JSON 快照）

### Requirement: 知库同源检索与页面阅读

`#/infra` 知库层 MUST 提供与 Agent 同源的只读检索与页面阅读能力，经由
`GET /api/infra/knowledge/search` → 平台 `/api/knowledge/search` 与 `GET /api/infra/knowledge/page?id=...` → 平台 `/api/knowledge/pages/<id>`。
检索命中片段中的 `<mark>` MUST 以高亮元素渲染，不得显示原始标签；知库未配置/不可达时 MUST 隐藏检索框并说明原因。

#### Scenario: 检索并打开页面

- **WHEN** 知库 HTTP 面可达且存在包含 RBAC 的页面，用户在知库层输入「RBAC」提交并点击命中项
- **THEN** 列表展示命中（标题/类型/信任/状态/高亮片段），点击后弹层展示 `/api/infra/knowledge/page` 返回的标题与正文，关闭后回到页面

#### Scenario: 知库不可用

- **WHEN** 知库未连接且平台不可达
- **THEN** 知库层不渲染检索框与命中列表，显示读面不可用及来源/缺口原因；若上游检索返回 `knowledge_index_not_ready` 则显示该错误码而非空结果

### Requirement: 既有管理面深链与层深链

每层头部 MUST 提供既有管理面深链（站内 hash 路由或平台外链）；`#/infra?layer=<id>` MUST 同步当前层，
从其他层点击指向 `#/infra?layer=...` 的链接 MUST 切换层。

#### Scenario: MCP 跨层跳到知库

- **WHEN** 在 MCP 层点击「知库服务条目」
- **THEN** hash 变为 `#/infra?layer=knowledge`，页面详情切到知库层；点击 RBAC 层「打开权限与决策」进入 `#/rbac`

### Requirement: 统一能力注册表

Facet MUST 以 `facet/capability-registry.js` 为唯一能力真相源，输出 providers 与 dashboards/toolkits/agents。
`GET /api/infra/overview` MUST 为 schemaVersion=2 并带 `capabilities`、`capabilityProviders`、`summary.capabilities`；
`/api/dashboards` 与 `/api/toolkits` MUST 是同一注册表的投影。平台六层 MUST 可声明自己的看板与工具包（owner=`layer:<id>`）。

#### Scenario: 注册表与目录投影同源

- **WHEN** 本地 3220 加载 3 个已安装 pack 后请求 `/api/infra/overview`、`/api/dashboards`、`/api/toolkits`
- **THEN** overview.schemaVersion=2；summary.capabilities 中 providers=11、dashboards=9、toolkits=9、agents=9、views=5、remoteProviders=1、remoteViews=5、layerDashboards=6、builtinDashboards=2、packDashboards=1、layerToolkits=3、packToolkits=6、roleTemplates=8、runtimeAgents=1；`/api/dashboards` 的 9 条 key 与 `overview.capabilities.dashboards` 逐项相等；`/api/toolkits` 的 9 条 key 与 `overview.capabilities.toolkits` 逐项相等；overview.md 含 `## Capability registry (shared by UI and agents)`

#### Scenario: 平台层声明自己的看板与工具包

- **WHEN** 打开 `#/infra` 知库层（基础层模式）或 `#/dashboards`
- **THEN** 知库详情出现「该层提供的能力」，展示看板「知库工作台」与工具包「知库只读检索」（allowTools=search_knowledge/read_page/search_feed/read_feed_page）；`/api/dashboards` 返回 6 条 layer 看板 + 2 条 builtin + 1 条 pack；`#/dashboards` 平台看板分组合并 builtin 与 layer，layer 条目显示「基础层: <providerName>」

### Requirement: 能力装配与视角投影

Pack 角色模板（`kind:"role_template"`）MUST 与 RBAC 运行时主体（`kind:"runtime"`）分开展示；
未被 RBAC 投影命中的角色模板 MUST 标 `rbac.bound=false` 并说明原因。`#/infra` MUST 支持
`view=layers|capabilities|agents` 三种投影与 `layer`/`pack`/`agent` 深链刷新恢复；页面 MUST 只消费注册表投影，不自行重算口径。

#### Scenario: Pack 基础层装配下钻

- **WHEN** 在 `#/infra` Packs 层点击「主理人团队」pack 卡
- **THEN** 出现 `data-pack-id=facet-steward-team` 的 Pack 基础层装配卡：装配链 Pack → 角色模板(5) → 工具包(3) → MCP 服务(3) → 交付面(0 看板·1 技能)；每个角色显示工具包引用、经 effectiveMcpTools 计算的 MCP 有效工具面（fd-memory 8 工具 / library 4 工具 / zhiyu-manager 7 工具）、steward-duty 与记忆策略 store.home=member 等轴；未声明看板时显示数量 0 而非伪造

#### Scenario: Agent 视角区分角色模板与运行时主体

- **WHEN** 在 Pack 装配卡点击主理人「在 Agent 视角打开」，再选中运行时主体 `layer:rbac:agent:acp-chat`
- **THEN** Agent 视角按「Pack 角色模板(8)」「运行时主体(1)」分组，顶部提示 8 个角色模板未绑定 RBAC；主理人详情显示有效工具面 3 个服务 19 个工具、技能 steward-duty、记忆策略四轴，RBAC 区显示「未绑定」并说明 RBAC 投影中找不到 `agent:steward`；运行时主体 `agent:acp-chat` 显示策略 2 与直接策略资源 `fs:<home>/finddata/* [read, update]`、`fs:<home>/.facet/worktrees/*`（allow/enforce）

#### Scenario: 能力目录反查消费方与深链恢复

- **WHEN** 切入 `#/infra?view=capabilities`，点击工具包层上的消费方 Agent 芯片；或直接刷新 `#/infra?view=agents&agent=pack:facet-steward-team:agent:steward`
- **THEN** 能力目录列出 Provider 供给方（11 个，含 remote:facet-cloud）、看板目录（9）、云端只读视图（5）与工具包目录（9），工具包卡显示 allowTools 或「全量工具面」以及 usedByAgents 芯片；点击芯片切到 Agent 视角并选中 `pack:facet-steward-team:agent:steward`；刷新该深链后仍停留在 Agent 视角且同一主体保持选中

### Requirement: 云端 remote provider 与只读视图投影

Facet MUST 把云端作为 `kind:"remote"` 的 capability provider（默认 `remote:facet-cloud`）接入统一注册表：
`facet/cloud-provider.js` 声明五个只读视图（`intro/packs/catalog/domains/docs`），
`GET /api/cloud-provider` 与 `GET /api/infra/overview` MUST 消费同一份 provider 声明与连接状态；
provider 可通过 `FACET_CLOUD_PROVIDER=off` 或 `FACET_CLOUD_DISABLED=1` 禁用，禁用时不得探测上游且 `views=[]`。
本地壳层 MUST 只把本地工作面放主导航，云端入口、全局帮助入口与「我的功能集」云端来源都 MUST 由该 provider 的 views 投影，不得在壳层硬编码一份平行清单。

#### Scenario: 云端 provider 声明与连接状态

- **WHEN** 本地 3220 未禁用云端，请求 `GET /api/cloud-provider` 与 `GET /api/infra/overview`
- **THEN** `/api/cloud-provider` 返回 `ok=true` 与 `provider.id=remote:facet-cloud`、`kind=remote`、`readOnly=true`、`status ∈ {connected,configured,unreachable}`（探测 `/api/health`，1.2s 超时、30s 缓存，未探测为 configured，失败为 unreachable）、`views` 五项只读视图；overview 的 `summary.capabilities` 含 `views=5`、`remoteProviders=1`、`remoteViews=5`，`capabilities.views` 每项 `source=remote`、`owner=remote:facet-cloud`、`readOnly=true`、`href`；Markdown 含 `### Remote provider views (read-only)` 并列出五个视图；能力目录模式显示 `云端只读视图（5）` 卡与 provider 条的 `5 只读视图` 及连接状态

#### Scenario: 壳层云端状态、全局帮助与云端来源

- **WHEN** 打开本地 3220 任意页面并等待 `/api/cloud-provider` 返回
- **THEN** 主导航只显示本地工作面；右上角「云端」下拉按钮显示连接状态（已连接/已配置/不可达），菜单项只列 provider.views 中除 docs 外的四项并按状态打勾，Esc/外部点击关闭；使用指南由 `aria-label=使用指南` 的全局帮助图标按钮承接并跳 `#/docs`；已登录打开 `#/packs?view=mine` 时在「我的功能集」下方渲染「云端来源」卡，显示 provider 名称/状态，并提供打开智能体市场与素材目录的入口；该子视图属于本地工作面，云端下拉仍显示「云端 · 状态」而非把其标成智能体市场

#### Scenario: 云端 provider 可禁用

- **WHEN** 以 `FACET_CLOUD_PROVIDER=off`（或 `FACET_CLOUD_DISABLED=1`）启动本地 Facet
- **THEN** `/api/cloud-provider` 不调用探测函数并返回 `provider.status=disabled`、`views=[]`；壳层隐藏云端下拉、云端帮助按钮与「我的功能集」云端来源卡，本地主导航与页面仍可用；overview 中 remote provider 仍以 `status=disabled` 出现在 provider 供给方条，`capabilities.views=[]`
