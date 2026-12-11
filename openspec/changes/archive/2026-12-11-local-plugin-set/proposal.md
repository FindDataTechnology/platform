---
stories:
  - us-local-zero-dependency
---

# Proposal

## Stories

- `us-local-zero-dependency`

## Why

蓝图 ac-lzd-1 点名「安装本地插件清单（mcp-local / proxy-local / dashboard-local）」。三件插件今天不存在——它们对应的是**已存在的核心能力**，按 ADR-0007 D2（差异收敛为插件清单、核心功能不临时分叉）应迁为插件：

1. **`mcp-local`**：`facet/mcp-catalog-local.js`（decouple-local-from-registry 落地）现在是核心模块，直接写死在 `facet/index.js` 的数据源切换里。迁为插件后，「本地目录源」成为可装卸的能力——这正是「用户本地装什么有什么」的形态。
2. **`proxy-local`**：`fd_open_data_mcp.proxy.injection.proxy_client` 是 ships-dark 的设计（未设 `FD_PROXY_FORWARDER` 时直连）——本地用户不需要代理提供者池；它作为线上插件更合理，本地装了一个用来**声明性关闭**的插件反而是噪音。**本 change 只做迁移判定与最小实现（一个声明 `provides.exec` 的占位插件包，证明 exec 适配器面的装载）**，不把它当本地必需件。
3. **`dashboard-local` 不可行**（详见 What Changes 的否决判定）：托管 URL 是固定公开契约，与插件命名空间规则冲突。

**为什么现在做**：插件宿主（facet-plugin-host）与首个真实插件（audit-ledger，已归档）已把「插件=pack 目录 + facetPlugin 段 + 真测试」的路径打通；三件迁移是它的一般化——每迁一件，`facet/index.js` 少一段写死的注册。这也是 us-local-zero-dependency 从「机制可用」走向「字面判据成立」的实体步骤。

## What Changes

- **`packs/mcp-local/`**：把 `facet/mcp-catalog-local.js` 的目录投影搬进插件 entry；插件提供 `GET /mcp-local/catalog`（或 `provides.surfaces: ["mcp-local-catalog"]`——字面名按宿主命名空间规则收敛，见 design「实施偏差 D4」）；`facet/index.js` 的数据源切换改为「装了该插件才有本地源」；未装时行为与 decouple 之前一致（远程 registry，若有配置）。
- **`dashboard-local` 的否决判定（并修订蓝图）**：`facet/pack-dashboard-routes.js` 的托管 URL 是 `/api/pack-dashboard/<packId>/`（ac-pnd-1 的判据对象），而插件宿主的路由命名空间规则要求插件路由必须落在 `/<pluginId>/` 下、不得覆盖核心前缀——两者不可同时成立。**结论：dashboard 托管不适合插件化**，本 change 修订蓝图 v11（ac-lzd-1 的插件清单改为 mcp-local / proxy-local），判定理由记入本 change 的 design。
- **`packs/proxy-local/`**：声明 `provides.exec` 的最小 exec 适配器插件（`exec-local` 的实际形态），证明 exec 面装载。
- **`facet/index.js` 收薄**：mcp 目录源从核心移除（迁出后仅作为插件的依赖库被 import）；示例：核心启动序列的 14 组路由减少一组。
- **测试**：三件插件各自的装载/路由/卸载测试；核心回归（既有 29 条插件测试 + 全部 facet 测试）。

## Capabilities

### New Capabilities

- `local-plugin-set`: 本地插件三件的迁移判定与实现契约——哪些核心能力应插件化（可装卸、URL 不固定）、哪些不（URL 是公开契约）、`mcp-local` / `proxy-local` 的实现与 `dashboard-local` 的否决理由。

### Modified Capabilities

- `facet-plugin-host`: 补「核心能力迁插件」的路径先例（mcp-local 是第一个从核心迁出的插件）。

## Impact

- 代码：`packs/mcp-local/`、`packs/proxy-local/`；`facet/index.js` 的数据源切换收薄；`facet/mcp-catalog-local.js` 保留为库（插件 import 它，不复制逻辑——同 audit-ledger 的模式）。
- **Non-goals**：不迁 dashboard 托管（URL 契约）；不动 proxy 的线上形态（fd-proxy-service 是独立项目）；不重定插件宿主契约。
- 风险：mcp-local 迁出后，未装插件的本地 facet 目录面为空——**这是设计意图**（诚实降级），但要在 `facet board` 的启动输出里明示「未装 mcp-local，目录面为空」。
