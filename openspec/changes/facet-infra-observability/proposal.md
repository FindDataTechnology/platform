---
stories:
  - us-infra-six-layer-overview
  - us-infra-agent-view
  - us-infra-same-snapshot-agent-readable
  - us-infra-capability-registry-views
lane: standard
---

# Proposal: facet-infra-observability — 平台基础层观测台与同源 Agent 读面

## Stories

- `us-infra-six-layer-overview`
- `us-infra-agent-view`
- `us-infra-same-snapshot-agent-readable`
- `us-infra-capability-registry-views`

## Why（2026-12-25 用户要求）

用户指出知库、永忆、RBAC、MCP、Skills、Packs 已是平台基础设施层，在 Facet 里「应该有很好的观察和管理」，
并且「我必须要看到这些，才能确信 agent 也能看到这些」。现状是六层各有读面但没有统一观测：
人类无法一处确认状态，未配置/空/读不到混在一起，MCP 目录缺工具快照时还会显示 0，Agent 也无法直接读取同一份事实。

同日用户追加：永忆/知库等基础层自身也会有 dashboard、toolkit；Packs 缺「基础层」整体展示；Agents 类似；
它们是同一批底层事实的不同视角产物。用户认可「Provider → Capability → Binding → Consumer 一条装配链，
四种投影」方案后补齐统一 capability registry 与三种页面模式。

## What Changes

1. **六层聚合快照（后端）**
   - 新增 `facet/infra-routes.js`，注册 `GET /api/infra/overview`（JSON）、`GET /api/infra/overview.md`（同源 Markdown）、
     知库只读代理 `GET /api/infra/knowledge/{health,pages,search,page}`。
   - 六层顺序 `knowledge,memory,rbac,mcp,skills,packs`；每层统一 `summary / agent / human / sources / gaps / details`。
   - 数据源：RBAC 本进程 `rbacStore`；MCP 复用 `mcpEntriesFn` 与 `mcpCatalogSource.report()`；Skills 复用 `skillsEntriesFn` +
     已安装 pack manifest；Packs 复用 `db.listInstalledPacks()`；知库走 `FACET_KNOWLEDGE_URL || PLATFORM_INTERNAL_URL`；
     永忆走 `FACET_MEMORY_URL || PLATFORM_INTERNAL_URL`；平台扩展技能走平台 `/api/extensions/skills`（需平台 token）。
   - `facet/index.js` 抽取共享 `mcpEntriesFn` / `skillsEntriesFn` 并注册路由；`normalizeInstalledPacks` 为纯函数。

2. **同一份快照，两个读者（前端 `#/infra`）**
   - 新增 `facet/web/src/lib/infra-client.ts` 与 `facet/web/src/InfraView.tsx`；App.tsx 增 `infra` 查看路由（登录后导航）、五语 `facetShell.entries.infra`。
   - 顶部六张层卡 + 总状态行；每层详情头（状态、角色、可数 summary、既有管理面深链）+ 左观测区 + 右侧「Agent 看到的是什么 / 数据来源 / 缺口与降级 / Agent 可读出口」。
   - 知库层：同源检索框（高亮 `<mark>` 片段）、页面清单与正文弹层；其余层：RBAC 投影/策略/裁决、MCP 服务表与 pack allowTools、Skills provenance、Packs 卡片、永忆条目与晋升（不可达时诚实降级）。
   - 操作：刷新、复制 Agent JSON、Agent Markdown 预览与复制；`#/infra?layer=<id>` 支持层深链与 hashchange 同步。

3. **统一能力注册表与四种视角（v2）**
   - 新增 `facet/capability-registry.js`：`normalizeInstalledPacks`、`platformProviderDeclarations`、`buildCapabilityRegistry`、
     `dashboardCatalogFromRegistry`、`toolkitCatalogFromRegistry`。Provider → Capability → Binding → Consumer 一条链，
     pack 角色模板（`kind:"role_template"`）与 RBAC 运行时主体（`kind:"runtime"`）分开；未绑定 RBAC 的角色模板显式标注。
   - 平台六层各声明 1 个看板和工具包：知库工作台 + 知识只读检索；永忆工作台 + 永忆召回/永忆写入与交接；RBAC 权限与决策；
     MCP 目录；技能目录；我的功能集。
   - `/api/infra/overview` 升到 schemaVersion=2，增加顶层 `capabilities`、`capabilityProviders`、`summary.capabilities`，
     Markdown 增加 `## Capability registry (shared by UI and agents)`；`/api/dashboards`、`/api/toolkits` 重写为同一注册表投影。
   - `#/infra` 顶部新增「基础层 / 能力目录 / Agent 视角」三模式：基础层每层显示「该层提供的能力」；
     Packs 卡可下钻 `PackAssemblyCard`（Pack→角色模板→工具包→MCP 服务→交付面，角色有效工具面、记忆策略）；
     能力目录展示 Provider 供给方、看板目录、工具包目录与 usedByAgents 反查跳转；
     Agent 视角分角色模板/运行时主体，展示有效工具面、技能/看板/记忆策略与 RBAC 放行面（含直接策略资源）。
   - `DashboardHubView` 平台看板区合并 builtin+layer 并显示「基础层: <providerName>」（五语 `facetFleets.board.hubLayerSource`）。
   - 深链：`#/infra?view=capabilities`、`#/infra?view=agents&agent=<key>` 可刷新恢复。

## 本轮不做

- 不在观测台内执行写操作（增删策略、装 pack、启停 MCP、改记忆），只深链既有管理面
- 不读取/修改 harness 会话工作目录下直接加载的 skills
- 不发布上线（按用户要求本地多轮迭代满意后再上线）
