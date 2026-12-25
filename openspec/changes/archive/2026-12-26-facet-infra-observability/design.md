# Design — facet-infra-observability

## D1. 原则：同一份快照，两个读者

观测台不是再做人肉 UI 汇总，而是让页面与 Agent 消费同一个对象：
`GET /api/infra/overview` 输出 schemaVersion=1 的 six-layer snapshot；Markdown 由同一函数 `buildInfraMarkdown(overview)` 渲染。
前端不自行计算口径，只展示快照。这样「人类看到 = Agent 读到」可以被同一组回归断言证明。

## D2. 每层统一形状

每层 `{ id, order, name, englishName, role, status, summary[], agent, human, sources[], gaps[], details }`：

- `status`: `ok | degraded | unconfigured | unavailable`，分别对应 可用 / 部分可用 / 未配置 / 读不到。
- `summary`: 可数事实数组 `{key,label,value,hint}`；读不到时 `value:null`，前端渲染为 `—`，绝不补 0。
- `agent`: `{ headline, scopes[], tools[], rows[], notes[] }`，描述 Agent 实际可见的声明面/投影面/允许集。
- `human`: `{ links[], notes[] }`，只深链既有管理面（`#/rbac`、`#/catalog?species=mcp|skill`、`#/packs`、`#/packs?view=mine`、平台 `/knowledge` `/memory`）。
- `sources`: `{ id, label, state, detail }[]`，逐条列出真实数据源及端点。
- `gaps`: `{ code, message }[]`，具名缺口（如 `memory_read_unavailable`、`platform_skills_unavailable`、`skills_catalog_empty`）。
- `details`: 页面渲染与智能体调试用的明细。

## D3. 数据源与诚实降级

| 层 | 数据源 | 降级口径 |
|---|---|---|
| knowledge | `FACET_KNOWLEDGE_URL || PLATFORM_INTERNAL_URL` 的 `/api/knowledge/*` 只读代理 | 未配置/不可达 → `unconfigured`/`unavailable`，页面不显示检索框；索引未就绪由上游返回 `knowledge_index_not_ready` |
| memory | `FACET_MEMORY_URL || PLATFORM_INTERNAL_URL` 的 `/api/memory/{entries,promotions}` | 未配置/401/503/连接失败 → `unavailable`/`unconfigured`，条目 value 为 null；仍展示 pack 声明的 fd-memory 工具 |
| rbac | 本进程 `rbacStore`（与 `#/rbac` 同一份 PG 策略与裁决） | 存储读失败 → `unavailable`；`directPolicies` 单列非目录策略（如 fs 路径），目录投影走 `projectViews` |
| mcp | `mcpEntriesFn` + `mcpSourcesFn` + 已安装 pack 绑定 | 插件未激活 → `unconfigured`；`numTools=0` 且无 toolList 视为「未携带工具快照」=`null`，不伪造 0 |
| skills | `skillsEntriesFn` ∪ 已安装 pack manifest ∪ 平台 `/api/extensions/skills`（需平台 token） | 目录空/平台未配置分别记 gap，不改写为同一状态 |
| packs | `db.listInstalledPacks()` | store 未就绪 → `installed_packs_store_unavailable`；空 → `no_installed_packs` |

## D4. 知库只读代理

- 上游基地址：`knowledgeBase || FACET_KNOWLEDGE_URL || platformBase || PLATFORM_INTERNAL_URL`。
- 代理只放行 `GET /api/knowledge/{health,pages,metrics,stale,search,page/:id*}`；`page` 用 query `?id=` 由前端逐段 encodeURIComponent 后调用，代理再拼接上游 `/api/knowledge/pages/<id>`。
- 响应原样透传上游 JSON 与 HTTP 状态，不缓存、不改写错误码，保证页面看到的与 Agent 直接调平台一致。

## D5. 前端信息架构

- 路由 `#/infra`（登录后）→ `InfraView`；`#/infra?layer=<id>` 写回 `history.replaceState`，并监听 `hashchange` 以便跨层深链（如 MCP → 知库服务条目）生效。
- 顶部六卡是主切换器，同时承担「一眼总览」；每张卡显示状态徽标与第一项 summary。
- 详情区在 `xl` 下为两列：左观测/管理入口，右固定 360px 放「Agent 看到的是什么」「数据来源」「缺口与降级说明」「Agent 可读出口」。
- 管理动作全部留在既有页面；本页只提供深链（站内 `<a href="#/...">`、平台外链 `target=_blank`）。
- 知库页内检索展示命中高亮的片段（解析 `<mark>` 为 `<mark>` 元素，避免显示原始标签）；点击命中或页面行打开正文弹层（`page` 接口，body/frontmatter）。
- 复制/预览：顶部「复制 Agent JSON」「Agent Markdown」；后者打开弹层先 GET `/api/infra/overview.md` 再允许复制，失败显示真实错误而不静默。

- v2 布局收敛：页头压成「标题行 + 操作按钮」+ 一行说明；状态条把健康度、关键计数与快照时间收进一条；一级模式 tab 改为带计数徽标的底线式并 sticky 置顶；基础层的六层切换改为紧凑统计 tab 条并在层视图内 sticky 吸附在模式 tab 下；Agent 视角把运行时主体排在角色模板前、主体清单 sticky 可独立滚动、详情双列顶部对齐避免运行时空白卡拉高。旧 testid（`infra-mode-*`、`infra-layer-tab-*`、`infra-headline-*`、`infra-status-*`、`infra-agent-item-*` 等）保持不变。

## D6. 可观测性与无副作用

- 所有只读接口不修改任何存储、不追加会话、不触发模型调用。
- 页面刷新只重新拉 `/api/infra/overview`；不会触发上游写操作。
- 对上游失败做并发请求序号防抖（requestSeq），旧响应不覆盖新状态。

## D8. 唯一真相源：capability registry

`facet/capability-registry.js` 是看板、工具包、Agent 主体三类能力的唯一聚合点：
`buildCapabilityRegistry({ packs, builtins, workspaceUrl, rbacLayer, platformDeclarations, remoteProviders })` 输出
`{ providers, capabilities: { dashboards, toolkits, agents, views } }`。所有读者都是它的投影：

| 读者 | 投影方式 |
|---|---|
| `GET /api/infra/overview`（JSON/MD） | `capabilities` + `capabilityProviders` + `summary.capabilities`；Markdown 增 `## Capability registry (shared by UI and agents)` |
| `GET /api/dashboards` | `dashboardCatalogFromRegistry`：key = `<ownerKind>:<...>:<dashboardId>`，顺序与注册表一致 |
| `GET /api/toolkits` | `toolkitCatalogFromRegistry`：同上，并带 `usedByAgents` |
| `#/infra` 三种模式 | 前端不重算口径，只读 overview 的 `capabilities` 与 `capabilityProviders` |
| `#/dashboards` | 合并 `source=builtin` 与 `source=layer` 为平台区，显示「基础层: <providerName>」 |
| `GET /api/cloud-provider` | `buildCloudRemoteProvider` 同一份 remote provider 声明 + 连接状态；壳层只消费它 |

## D9. 一条装配链，四种视角

- **Provider**：`host:facet`（宿主内置）、`layer:knowledge|memory|rbac|mcp|skills|packs`（平台层声明）、`remote:facet-cloud`（云端只读供给，可禁用）、`pack:<packId>`（已装功能集）。
  每个 provider 产出 `{ id, kind, name, dashboards, toolkits, agentCount }`。
- **Capability**：Dashboard / Toolkit / Agent 三类。Toolkit 保留 `allowTools` 或 `fullSurface`，Agent 保留
  `effectiveServers`（按 `lib/pack-manifest.js` 的 `effectiveMcpTools` 计算）、`declaredToolCount`、`skills`、
  `memoryPolicy`、`memoryGuidance`、`dashboards`、`serving`。
- **Binding**：pack 角色模板 → 工具包 id → MCP 服务 → allowTools；RBAC 投影匹配用 `agent:<role>` 作主体名。
- **Consumer**：`usedByAgents`（Toolkit 被哪些 Agent 模板使用）与 `rbac` 绑定状态（角色模板是否被 RBAC 命中）。

页面四种投影：
1. 基础层供给面（`view=layers`）：六层状态/摘要/缺口 + 每层 `LayerCapabilitiesCard`（owner=`layer:<id>` 的看板与工具包）。
2. Pack 基础层装配面（Packs 层下钻 `PackAssemblyCard`）：装配链 chips（Pack→角色模板→工具包→MCP 服务→交付面），
   角色卡（工具包、MCP 有效工具面、技能、记忆策略轴），工具包绑定角色，MCP allowTools，看板、技能、记忆策略。
3. Agent 主体面（`view=agents`）：按 `kind` 分组为「Pack 角色模板」与「运行时主体」；详情展示有效工具面、
   技能/看板/记忆策略与 RBAC 放行面。角色模板未在 RBAC 投影命中时 `rbac.bound=false` 并明示「未绑定」；
   运行时主体展开 `directPolicies` 资源/动作/effect/mode（如 fs 路径）。
4. 能力目录消费面（`view=capabilities`）：Provider 供给方条 + 看板目录（layer/builtin/pack 分组）+ 工具包目录
   （layer/pack 分组，显示 allowTools 或全量工具面 + usedByAgents 芯片，可跳 Agent 视角）。

## D10. 平台层声明（第一版为代码内声明）

`platformProviderDeclarations({ workspaceUrl })` 在注册表内声明六层各自的看板与工具包（不开放任意写入）：

| 层 | 看板 | 工具包 |
|---|---|---|
| knowledge | 知库工作台（external `${workspaceUrl}/knowledge`） | knowledge-read（fd-knowledge：search_knowledge/read_page/search_feed/read_feed_page） |
| memory | 永忆工作台（external `${workspaceUrl}/memory`） | memory-recall（fd-memory 只读工具集）、memory-curator（写页/交接工具集） |
| rbac | 权限与决策（native `#/rbac`） | — |
| mcp | MCP 目录（native `#/catalog?species=mcp`） | — |
| skills | 技能目录（native `#/catalog?species=skill`） | — |
| packs | 我的功能集（native `#/packs?view=mine`） | — |

`FACET_PLATFORM_WORKSPACE` 经 `dashboard-routes.js`/`toolkit-routes.js` 透传为 `workspaceUrl`；未设置时 external 看板仍可展示站内/平台默认地址。

## D11. 深链与路由状态

- `#/infra?view=layers|capabilities|agents`，叠加上下文参数 `layer=<id>`、`pack=<packId>`、`agent=<agentKey>`。
- `readInfraHash()` 解析，`writeInfraHash()` 用 `history.replaceState` 写回并监听 `hashchange`；
  刷新 `#/infra?view=agents&agent=<key>` 仍停在 Agent 视角且同一主体选中。
- 旧链接 `#/infra?layer=<id>` 默认 `view=layers`，保持第 6 轮 E2E 全部 testid 与行为不变。

## D12. 验证策略（v2 追加）

- 后端：`facet/capability-registry.test.mjs`（6 用例）+ `facet/dashboard-routes.test.mjs`、`facet/toolkit-routes.test.mjs`、
  `facet/infra-routes.test.mjs` 适配 layer 投影与平台层工具包在 store/read failure 下仍在。
- 前端：`npm --prefix facet/web run build` 通过。
- 本地 3220 实测：`/api/infra/overview` schemaVersion=2（10 providers / 9 dashboards / 9 toolkits / 9 agents），
  `/api/dashboards`、`/api/toolkits` key 与注册表逐项一致；旧 `test-infra-view.mjs` 回归 PASS。
- 新 Playwright E2E `test-infra-capabilities.mjs`：STEP0–7 覆盖注册表/目录同源、三层模式、Pack 装配下钻、
  角色模板与运行时主体对比、能力目录反查跳转、DashboardHub layer 看板、Agent 深链刷新恢复；截图留存。

## D7. 验证策略

- 后端纯函数单测：`facet/infra-routes.test.mjs`（6 用例：packs 归一、MCP 层、Skills 层、RBAC 投影与 directPolicies、Packs 层、六层聚合 + Markdown 同源）。
- 本地实测（3220 + 临时数据根复制真实 packs + 本地 fd-knowledge fixture 3212）：`/api/infra/overview` 真实返回 43 MCP / 3 packs / 3 知库页 / 2 RBAC 策略，永忆诚实 unavailable；Markdown 同源。
- Playwright E2E `test-infra-view.mjs`：六层切换、知库检索与正文弹层、MCP 过滤/展开/跨层深链、RBAC 投影与裁决、Skills provenance、Packs 卡片、复制/预览；截图留存。

## D13. 云端作为 remote provider（v3 追加）

- **声明位置**：`facet/cloud-provider.js` 是云端供给的唯一声明点。
  `CLOUD_VIEW_DEFS` 固定五个只读视图：`intro → #/`、`packs → #/packs`、`catalog → #/catalog`、`domains → #/domains`、`docs → #/docs`。
  `buildCloudRemoteProvider({ env, probeResult })` 输出 `{ id:"remote:facet-cloud", kind:"remote", name, endpoint, status, readOnly:true, checkedAt, latencyMs, error, views }`。
- **状态口径**：`connected`（探测 `/api/health` 2xx）、`configured`（已配置未探测；单元测试 direct 调用默认值）、
  `unreachable`（超时/HTTP 非 2xx/网络错误）、`disabled`（`FACET_CLOUD_PROVIDER=off|0|false|disabled|none` 或 `FACET_CLOUD_DISABLED=1|true|yes|on|off|disabled`）。
  端点取 `FACET_CLOUD_URL || PLAZA_SITE_BASE || https://facet.finddatatech.cloud`。
  探测 1.2s 超时，结果（含失败）按 endpoint 缓存 30s，`/api/cloud-provider` 与 `/api/infra/overview` 共用同一缓存；禁用时不探测。
- **注册表接入**：`CAPABILITY_PROVIDER_KINDS` 增 `remote`；`buildCapabilityRegistry({ remoteProviders })` 把 views 规范化进
  `capabilities.views`（key=`<providerId>:view:<id>`，含 source/owner/providerStatus/readOnly），provider 条计入 `counts.views`；
  summary 增 `views` / `remoteProviders` / `remoteViews`。dashboards/toolkits 目录不受影响。
- **壳层投影**：`App.tsx` 启动时请求一次 `/api/cloud-provider`，不再维护静态 `cloudTabs`：
  - 主导航只保留本地工作面；云端菜单按钮显示当前页名/「云端」+ 连接状态（颜色点 + 文案），菜单项取 `provider.views` 中除 `docs` 外的四项；
  - `docs` 视图投影为 header 右侧全局帮助图标按钮（`facet-help-button`，aria-label 使用 `facetShell.entries.docs`），点击 `#/docs`；
  - 「我的功能集」底部 `CloudSourceCard`（`facet-cloud-source`）消费同一份 views，提供打开市场/目录的入口与 provider 状态；
  - `status=disabled` 时云端下拉、帮助按钮、云端来源卡同时隐藏；请求失败按 `unknown`（未检测）显示禁用态按钮，不伪造已连接。
- **可观测面**：`#/infra?view=capabilities` 的 Provider 条多出 `remote:facet-cloud`（5 只读视图 · 状态 · endpoint），
  下方新增「云端只读视图（5）」卡；禁用态显示「云端 provider 当前为已禁用，未声明任何视图」；Markdown 增 `### Remote provider views (read-only)`。
- **测试**：`facet/cloud-provider.test.mjs`（配置/禁用/状态映射/探测缓存与超时/路由不探测 disabled）+
  `facet/capability-registry.test.mjs`（remote provider 与 views 投影/disabled 0 views）+ 既有 24 项路由/注册表测试回归。
  本地 3220：`/api/cloud-provider` 实测 `connected`，`/api/infra/overview` summary 为 11 providers/5 views/remoteProviders=1；
  `test-shell-nav.mjs` 覆盖主导航、云端状态、4 菜单项+帮助、云端来源、1180 单行与英文 locale；`test-infra-capabilities.mjs` 增云端 provider 与视图卡断言；旧 `test-infra-view.mjs` 回归。

## D14. 本地壳层导航（v3 追加）

- 主导航（`facet-tabs`）只保留本地工作面：对话（公开）、基础层/创作台/看板/我的团队/权限与决策（登录后）。
- 云端五页从主导航移出；右上角为 provider 驱动的「云端」菜单 + 全局帮助按钮；身份入口 `facet-brand` 仍可点击回 `#/`。
- 「我的功能集」（`#/packs?view=mine`）是本地工作面：虽然 hash 落在 `#/packs`，云端菜单不得把它标记为「智能体市场」激活态。
- 五语 locale 增 `facetShell.cloudMenu.{label,hint,status.{connected,configured,unreachable,disabled,unknown,loading},sourceTitle,sourceHint,sourceAction}`，由 `npm --prefix facet/web run build` 内的 `check-locales` 校验同步。
