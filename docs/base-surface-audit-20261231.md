# 壹座 Base 展示面审计（2026-12-31）

> 范围：仓库 `web/`（壹座 Base 前端）+ `server.js` / `gateway/` / `facet/` 的接口承接；
> 对照对象为 `facet/web/`（千面 FACET 前端）与 `packages/core/src/shared` 共享层。
> 方法：源码路由/接口归属核对 + 本机 `127.0.0.1:3000` 真机逐路由探测（挂接本机 FACET 3155）
> + 生产 `https://platform.finddatatech.cloud/api/config` 只读抽查。

## 结论

Base 当前不是「一两个页面漏了接线」，而是**共享 UI 已经先渡到 core、展示契约与 API 承接还没渡过去**：

1. **共享页面在 Base 里没有同源 API 入口**：AbilityCatalogView、AbilityPortfolioBoard、
   WorkbenchRoute、Tide 人类控制台等共享视图都已在 Base 导航里挂出，但它们依赖的
   `/api/abilities*`、`/api/ability-catalog`、`/api/ability-inventory`、
   `/api/workbench-specs*`、`/api/dashboards`、`/api/tide/*`、`/api/whoami` 原来只在
   FACET 服务或网关的旧代理白名单里，Base 同源请求直接 404。真机表现：
   - `/abilities`：`Failed to load the versioned ability registry`
   - `/abilities/board`：`Ability portfolio board unavailable`
   - `/workbench/:specId`：`SPEC_FETCH_FAILED`（HTTP 404）
   - `/tide`：旧只读台账页，无控制台数据。

2. **Tide 展示两套实现**：Base `/tide` 是 `TideBoardPage` 的只读任务表，只读
   `TIDE_BOARD_URL/api/tide/tasks`；FACET `#/tide` 是 `HumanBoardView` 控制台
   （attention / agents / lanes / stories / evidence / mappings / activity / config +
   task thread / intervene）。用户看到的「Base 只有看板、FACET 是控制台」就是这个分叉。

3. **生产配置里 Tide 地址浏览器不可达**：生产 `platform.finddatatech.cloud/api/config`
   返回 `tideBoardUrl: "http://10.43.71.119:3200"`（集群内网络地址 + HTTP 混合内容），
   即使新版前端部署上去，浏览器也不能直连。必须走同源代理，不能把集群地址下发给浏览器。

4. **Pack 展示面仍是两套**：
   - `packages/core/src/lib/surfaces.ts` 的 `declaredSurfaces()` 只被 Base 的
     `Sidebar` / `WorkbenchPanel` 消费；FACET 的导航仍是自有的 `facet/web/src/nav-model.ts`。
   - FACET 有 pack 看板总览（`#/fleets?view=boards` + `PackWorkbenchView` /
     `BoardWorkbenchView`，读 `/api/mypacks`、`/api/dashboards`）；Base 没有 `/dashboards`
     路由，只有单 pack 的 `pack-dashboard` 链接（`AgentSpecSheet` 里的 `packDashboardHref`），
     所以「同一 pack 装进两边展示不同」不是错觉。
   - 两边导航结构也不同：Base 是 `NAV_ZONES` 五区 + `/slug`；FACET 是主行 + 控制台分组 +
     `#/slug` hash 路由。二者没有共享的展示贡献/路由解析层。

5. **仍然存在的真机/集成缺口**（本次探测的剩余非 404 或环境相关项）：
   - `/memory`：`503 /api/memory/entries`、`500 /api/voice/captures`（本机 fd-memory /
     voice capture 服务未接上；页面目前会显示未接入/错误态，非本轮代理改造范围）。
   - `/recruitment`：`404 /api/recruitment/sources`、`/job-postings`、`/device`（招聘领域
     Ability 接口尚未落地，页面已有诚实未接线提示）。
   - `/zhiyu`、`/teams/directory`：`404 /api/zhiyu/*`、`/api/teams/directory`。这些路由
     由 gateway 进程挂载，本机只启动 cell `server.js` 时不存在；直接在 Base cell 部署
     而非 gateway 部署时需要补代理或确认部署形态。
   - `/fleets`：`403 /api/input-requests`；`/channels`：`403 /api/channels`。本地无登录
     身份下的鉴权/权限拒绝，需在带真实登录态的生产环境复验，不要据此判为页面坏。
   - `/workbench/<specId>`：`/api/ability-ops/*` 在本地 FACET 数据中 404（示例 board 引用
     的 ability ops 未安装/未产出）；接口已通，剩余是本地数据/板卡依赖。

## 本次已落地（同一提交批次）

### 1. 同源 FACET 读面代理（P0）

- `gateway/facet-proxy.js`
  - 新增 `registerFacetHostedSurfaces()`：

    | 前缀 | 用途 |
    | --- | --- |
    | `/api/abilities`、`/api/abilities/*` | 版本化 Ability 注册表 |
    | `/api/ability-catalog`、`/api/ability-inventory` | Ability 目录 / 组合看板 |
    | `/api/ability-ops`、`/api/ability-ops/*` | Workbench widget 的 ability op 读面 |
    | `/api/workbench-specs`、`/api/workbench-specs/*` | Workbench 规格 |
    | `/api/dashboards`、`/api/dashboards/*` | 统一看板读面 |
    | `/api/whoami` | 共享 Pack 组件的身份读取 |
    | `/api/tide`、`/api/tide/*`、`/api/browser/evidence*` | Tide 控制台 + 证据 |
  - `registerFacetProxy()` 在原有 `/api/packs`、`/api/vendors`、`/api/market`、
    `/api/facet/mobile` 基础上自动挂上以上读面；走同一条 `x-facet-token` +
    `x-facet-user` 身份通道，浏览器只看到同源地址。
  - 兼容宿主已挂 `express.json()` 的情况：若 body 已被解析，转发时重新序列化，避免
    `POST /api/tide/intervene` 被转成空 body。
- `server.js`
  - 单进程/本地开发在设置 `FACET_BASE_URL` / `TIDE_BOARD_URL` 时同样挂载这些代理
    （`FACET_BASE_URL` 设置时整套 FACET 代理接管；Tide 地址独立时只代理 Tide 前缀）。
- 测试：`scripts/test-base-surface-proxy.mjs`（3 项，覆盖前缀/身份/method+body/独立
  Tide origin）。
- 探测复验（`127.0.0.1:3000`）：`/api/abilities`、`/api/ability-inventory`、
  `/api/workbench-specs`、`/api/dashboards`、`/api/tide/attention`、`/api/packs`、
  `/api/whoami` 全部 `200`。

### 2. Tide 控制台两边共用（P0）

- 共享层新增 `packages/core/src/shared/components/tide/`：
  `HumanBoardView.tsx`、`MultiAgentGrid.tsx`、`TaskThreadPanel.tsx`、`ThreadInbox.tsx`、
  `conversation-model.ts`、`multi-agent-model.ts`、`session-timeline.ts`、
  `local-i18n.ts` / `local-i18n.en.json`。
- `facet/web/src` 对应文件改为薄 re-export（`HumanBoardView.tsx` 等），FACET `#/tide` 仍用
  同一实现；FACET 现有测试 `conversation-model.test.mjs`、`multi-agent-model.test.mjs`、
  `session-timeline.test.mjs` 共 26 项通过。
- `HumanBoardView` 新增可选 `onNavigate` 适配器：FACET 未传时维持原来的 hash 跳转；
  Base 通过 `useSearchParams` 把子视图写到 `?view=stories|agents|...`，浏览器后退/刷新
  可复现。
- `web/src/pages/TideBoardPage.tsx` 改为挂载共享 `HumanBoardView`（默认控制台），
  `?view=tasks`（以及旧 Communication Center 深链 `/tide?change=<id>`）保留原有只读台账；
  台账请求改为同源 `/api/tide/tasks`，证据图也走同源代理。
- 多语言 `tideBoard.title/subtitle` 五语更新为「潮汐控制台 / Tide Console」及控制台说明。
- 探测：`/tide` 真机已显示「What I should care about / Agents / Lanes / Product story
  panorama / Customer evidence / Evidence mappings / System activity / Configuration」，
  加载到真实 attention 任务（如 `bl-tide-reader-env-gated-coverage`、`Failed · 15 failed`
  分组），无 page error、无 Tide API 4xx；点击 `Product story panorama` 后 URL 正确变为
  `/tide?view=stories`。
- 移动端 Tide 台账探针改为访问 `/tide?view=tasks`（保留原台账页验收）。

### 3. 尚未在本批次完成（按优先级）

1. **发布生产**：本地改动尚未滚到 `platform.finddatatech.cloud`；当前生产
   `/api/config` 仍返回集群内 `http://10.43.71.119:3200` 且无 `resolvedLayout`。
   发布前需先确认生产 gateway 使用新版 `registerFacetProxy`，再用真实登录态复验
   `/tide`、`/abilities`、`/abilities/board`、`/workbench/:specId`。
2. **Pack 看板统一到 Base**：把 FACET 的 board hub / pack workbench 读面（至少
   `/dashboards` 路由 + 已安装 pack 看板列表）做成共享组件或 Base 页面；让 Base 与 FACET
   共用 `declaredSurfaces()` + pack board 注册表，而不是只在 Base 显示 `surfaces`、只在
   FACET 显示 boards。同步补 `check:locales`/e2e 对同一 pack 的双壳断言。
3. **导航契约合一**：把 Base 五区与 FACET IA 收敛到一份 surface/route 契约（保留各自
   壳层布局与 hash/path 适配器），消除硬编码 `facet/web/src/nav-model.ts` 与
   `packages/core/src/lib/surfaces.ts` 双源。
4. **清理共享层重复**：`local-i18n` 目前在 core 与 facet 各有一份（先保行为一致，后续
   收成 core 单源）；`HumanBoardView` 中 `window.prompt` 文案仍为中文，后续走 i18n。
5. **本地/集成缺口复验**：memory 503/500、recruitment 404、zhiyu / teams directory
   gateway-only、fleets/channels 403 —— 逐项确认是环境未启动、权限模型还是接口未实现，
   再决定补 proxy、补能力还是保留诚实空态。

## 真机探测记录（本机 127.0.0.1:3000，FACET 3155）

| 路由 | 改造前 | 改造后 |
| --- | --- | --- |
| `/tide` | 旧只读 Tide 表；`/api/tide/attention` 等 404（仅直连外部 URL 读 tasks） | 共享控制台；attention 真数据；同源代理 200 |
| `/tide?view=tasks` | — | 旧台账保留，同源 `/api/tide/tasks` |
| `/abilities` | `/api/abilities` 404，报错 "Failed to load versioned ability registry" | 同源代理 200，注册表加载 |
| `/abilities/board` | `/api/ability-inventory` 404，`Ability portfolio board unavailable` | 同源代理 200，不再报 unavailable |
| `/workbench/investment-research-board` | `/api/workbench-specs/...`、`/api/ability-catalog` 404 | 同源代理 200；剩余 `/api/ability-ops/*` 为本地数据缺板卡依赖 |
| `/agents?tab=mine` | `/api/whoami`、`/api/packs` 不可用（需网关/FACET） | 同源代理后 My Roles / 已安装 pack 正常加载 |

其他探测（未在本批处理，留作跟踪）：

- 31 条 Base 路由扫描后剩余非 404 项：`/memory` 503/500、`/fleets` 403 `/api/input-requests`、
  `/channels` 403 `/api/channels`；环境依赖：`/zhiyu`、`/teams/directory`（gateway-only）；
  领域数据依赖：`/recruitment`、`/workbench/...` 的 `/api/ability-ops/*`。
- 生产只读抽查（2026-12-31）：`platform.finddatatech.cloud/api/config` 返回
  `tideBoardUrl="http://10.43.71.119:3200"`、无 `resolvedLayout`；首页脚本
  `assets/index-DLNHOKcp.js`，与本地 workbench 构建版本不同步。

## 2026-12-31 续：交互对齐（P1）

- **Dashboards / Pack Workbench 统一**：把 FACET 的 `PackWorkbenchView`、`BoardWorkbenchView`、`pack-workbench-model`、`my-packs-model` 移入 `packages/core/src/shared/components/workbench/`，FACET 改为薄 re-export；新增 `workbench-links.ts` 做 hash ↔ path 路由适配（`#/dashboards` ↔ `/dashboards`、`#/packs/*` ↔ `/packs` / `/agents/*`、`#/tide` ↔ `/tide`）。
- **Base 新路由与导航**：`/dashboards`（Pack Workbench 首页/IP）与 `/dashboards/:key`（workbench-spec 实时看板渲染），左侧导航新增 `Dashboards / 看板`（`nav-dashboards`，五语文案齐备），并同步 factory preset 计数测试。
- **Pack 看板 iframe**：由 Base 自己的 `registerPackDashboardRoutes`（`server/routes/packs.js`）从本 cell 的 `installed_packs` 提供；不代理到 FACET（见下节边界收口）。
- **稳定性**：`server/custody-backup.js` 的定时 tick 捕获设置表读取异常，避免本地首次 5 分钟 tick 因缺表把整个 server 打崩、被 supervisor 循环重启。
- **测试**：新增 `scripts/test-workbench-links.mjs`；Base `tsc`、`check-locales`、Base/FACET `vite build` 通过；186 项相关 node 测试通过。

## 2026-12-31 续：安装面 / 运行面边界收口

澄清结论：**Pack 安装中心仍是壹座 Base；FACET 只是运行态能力面**，不是第二个安装中心。

- **安装权威（Base）**：`server/routes/packs.js` 注册 `GET /api/mypacks`、`POST /api/mypacks/install`、`DELETE /api/mypacks/:packId` 等 cell 侧路由，写入本 cell 的 `installed_packs`；`GET /api/pack-dashboard/*` 也由 Base 从本 cell 已安装 pack 提供字节。
- **只读投影（FACET）**：`facet/mypacks-routes.js` 只提供 `GET /api/mypacks` 读面；`facet/index.js` 的 `app.all("/api/mypacks")` / `app.all("/api/mypacks/*")` 继续以 501 `INSTALL_IS_A_BASE_SURFACE` 拒绝任何写操作，文案明确“安装/卸载由壹座统一管理”。
- **代理白名单收口**：`gateway/facet-proxy.js` 的 `FACET_HOSTED_SURFACE_PATHS` 不再包含 `/api/pack-dashboard`、`/api/pack-dashboard/*`（以及原本就不包含 `/api/mypacks`）。共享 FACET 的 `installed_packs` 可能与本 cell 无关，把 Base 的已装 Pack 看板字节代理到 FACET 会造成 404 或跨 cell 错位；Base 继续用本地 `registerPackDashboardRoutes`。FACET 仍承接 `/api/dashboards`、`/api/workbench-specs`、`/api/ability-ops`、`/api/ability-calls` 等运行读面。
- **Base `/dashboards` 文案标注**：共享 `PackWorkbenchView` 新增 `host?: "facet" | "base"`（默认 `facet`）；Base `PackWorkbenchPage` 传 `host="base"`，页面顶部常驻提示条 `facet-workbench-source-boundary`：「已安装 Pack 由壹座安装表管理（安装/卸载在壹座完成）；看板目录与运行面由 FACET 提供。」首页 eyebrow 同步改成「壹座 · PACK 工作台」，五语文案齐备。FACET 自身 `#/dashboards` 不显示该提示，保持原样。
- **测试**：新增 `scripts/test-pack-install-boundary.mjs`（4 项：白名单不含安装/pack-dashboard 路径、Base 挂载安装/看板路由、FACET 只读且写面 501、Base 视图标注边界与五语 key）；`scripts/test-base-surface-proxy.mjs` 改为断言 `/api/mypacks` 与 `/api/pack-dashboard/*` 不转发到上游。
- **单机前提**：本地 Base 与 FACET 共用同一 PostgreSQL `installed_packs`，所以两边列表一致；托管/多 cell 拓扑下 FACET 读面与本 cell 安装表不一致的问题属于部署存储边界，需保证 FACET 的只读投影指向该 cell 的 `installed_packs`（或由 Base 提供该投影）。
