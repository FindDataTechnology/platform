---
stories:
  - us-pack-carries-dashboard
  - us-dashboard-three-channels
---

# Proposal

## Stories

- `us-pack-carries-dashboard`
- `us-dashboard-three-channels`


## Why

用户的原始诉求：「tide 的 dashboard 太简陋；他不应该和壹座绑定，应该是自己独立的 dashboard；这是 facet 的包，或者说 **facet 就应该支持这种复杂的 dashboard，这是必须的**；壹座和 facet 需要的是一个**发现和管理 packs 的 dashboard** 机制」。

三条现状事实（都核实过）：

1. **dashboard 被钉在壹座**：`web/src/pages/TideBoardPage.tsx` 是壹座 web 的一个 first-party 页面，经 `/api/config.tideBoardUrl` 指向 facet 读端点。facet 自己反而没有平级的 dashboard 面。
2. **pack 的 dashboard 是纯声明式、且只限 7 种块**：`lib/console-blocks-spec.js` 的 `CONSOLE_BLOCK_SPECS` 封闭集 = `team / stream / kpi / decisions / spend / orchestration / wave`；声明禁 URL/凭据（`FORBIDDEN_DECLARATION_KEYS` 每层校验），渲染由共享 `ConsoleBody` 画。**pack 无法携带自己的 UI 代码**——复杂 dashboard 的通道不存在。
3. **但资产通道其实已经有先例**：`skill.files` 让 pack 可以携带任意文件（`pack-store.js` :585/:607），`parsePackage` 处理多文件包。**缺的不是「pack 能不能带文件」，而是「pack 带的 web 资产怎么被安全托管与嵌入」**。

所以正确的修法不是「给 tide 做一个 dashboard 页面」，而是**把「pack 原生 dashboard」升为 facet 的机制能力**：
- pack 可以在 manifest 声明 `dashboard`（区别于声明式 `console.blocks`），携带自己的前端资产（HTML/JS/CSS bundle）；
- facet 负责托管这些资产（同源静态服务 + sandbox iframe，沿用 `preview-sandbox.js` 与 `external-services.js` 的既有纪律）；
- 壹座通过既有 `external-service` 嵌入机制消费（catalog 声明 + `/external/:appId`），**不新增任何绑定**；
- tide dashboard 就是**第一个真实的 pack 原生 dashboard**（tide-coding-fleet 的 manifest 声明它），同时具备「发现和管理 packs」的面——因为它本身就是 pack 目录的管理视图。

## What Changes

- **manifest 新段 `dashboard`**（与 `console` 平级，闭集扩展）：`{ entry: "web/index.html", assetsDir: "web/", title, height? }`。与 `console.blocks` 的差异：`console` 是**声明式块**（平台渲染，零代码），`dashboard` 是**自带代码的面**（pack 提供 bundle，平台托管）。两者可共存（pack 可同时有 console 块与自定义 dashboard）。
- **pack 校验扩展**：`dashboard` 段校验——entry 必须在 pack 文件集内、assetsDir 内文件总量/单文件大小上限、禁路径穿越（复用 `safePackagePath`）、**禁任何 URL/凭据/命令键**（沿用 `FORBIDDEN_DECLARATION_KEYS` 纪律，dashboard 段是纯资产指针非配置）。`PACK_LIMITS` 增 `maxDashboardBytes`。
- **facet 托管面**：新路由 `GET /api/pack-dashboard/:packId/*`：
  - 从已安装 pack 的落盘文件读资产（安装时 `skill.files` 同款落盘机制扩展）；
  - 安全头：`CSP: sandbox`（with `allow-scripts`）、正确 MIME 白名单（复用 `files.js` 的 safe-type 纪律）、禁 dotfile/穿越；
  - 无凭据注入（dashboard 是纯静态前端，数据由它自己经公开 API 取——**首版只给只读数据面：/api/tide/overview、/api/tide/tasks、catalog 读端点**）。
- **嵌入机制（不新增绑定）**：壹座经既有 `external-service`（catalog 声明 `kind:"external-service"` + `/external/:appId` iframe）；facet 经既有 embedded app 机制同理；**也可直接 standalone 打开托管 URL**（三通道，同一份资产）。
- **tide dashboard 作为首个 pack 原生 dashboard**：tide-coding-fleet pack 增 `dashboard` 段 + `web/` 资产（一个静态 SPA，用 facet-components 的产物构建，读 /api/tide/* 与 catalog 读端点），功能含：KPI（在跑/阻塞/24h 通过率）、波次泳道（/api/tide/overview）、任务表（真分页/行操作/取消）、**pack 发现与管理面**（列已装 pack、版本、更新可用、打开 pack 详情）。
- **壹座 /tide 页退役**（改为重定向到嵌入的 dashboard 或删除——由实施时按 external-service 嵌入效果定）。

## Capabilities

### New Capabilities

- `pack-native-dashboard`: pack 声明 `dashboard` 段并携带自有前端资产、facet 安全托管（CSP sandbox/MIME 白名单/无凭据注入）、三通道嵌入（壹座 external-service / facet embedded app / standalone）的完整契约。
- `tide-dashboard-app`: 首个 pack 原生 dashboard 的功能契约——KPI/波次泳道/任务表（真分页+取消）/pack 发现与管理面；纯静态 SPA，数据来自既有只读 API。

### Modified Capabilities

- `pack-console`: `console.blocks` 声明式面与 `dashboard` 代码面并存的分工（console=平台渲染零代码；dashboard=自带代码被托管）；两者可共存。

## Impact

- **代码**：`lib/console-blocks-spec.js` 邻域新增 `lib/pack-dashboard-spec.js`（dashboard 段的 spec/校验）；`lib/pack-manifest.js`（段校验接入 + limits）；`pack-store.js`（安装时落盘 dashboard 资产，复用 skill.files 同款）；facet 新路由 `facet/pack-dashboard-routes.js`；`facet/index.js` 挂载。
- **资产**：`fleet-packs/tide/tide-coding-fleet/` 增 `web/`（构建产物，facet-components 构建一个静态 SPA）+ manifest `dashboard` 段。
- **分发**：pack 体积上限调整；市场安装流程对 dashboard 资产做体积校验与落盘；snapshot 导出包含哈希。
- **壹座**：catalog 一条 external-service 条目（指向 facet 托管地址）+ `/tide` 旧页退役。
- **Non-goals**：不给 dashboard 注入凭据（首版只读公开数据面）；不允许 dashboard 内执行任意服务端代码（纯静态前端 + 既有只读 API）；不改 `console.blocks` 的既有 7 块语义；不做 dashboard 的服务端渲染（纯 SPA）。
- **风险**：pack 携带可执行前端代码是供应链面——CSP sandbox iframe（无 allow-same-origin）+ 内容审校（安装预览时展示 dashboard 存在与来源）+ 体积上限三重门；与「pack 禁命令/URL」的既有纪律的边界要在 spec 里写死（dashboard 资产是**静态文件**，不是配置；资产内不得含任何凭据字面量，来源审计门沿用）。
