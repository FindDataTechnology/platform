# Proposal

## Why

`pack-declared-builtin-surfaces` 的核心承诺是「装了就出现、卸了就消失」（proposal/规格都这么写）。知识库已按此改造，后续 memory/zhiyu 也将在同一 seam 上接。但客户端今天**做不到这件事**：

- `web/src/hooks/useAppConfig.ts` 是一个 module 级 store，只在启动时由 `main.tsx:31` 调一次 `loadAppConfig()` 拉 `/api/config`；此后没有任何订阅或重拉。
- 安装/卸载 pack 的服务端确实广播了 `catalog_changed`（`server/routes/packs.js:539`），但 `App.tsx:226-232` 收到后只 `listCacheInvalidate("catalog")`，**不重拉部署 layout**。
- 于是 `resolvedLayout.declared` 在客户端保持旧值；`Sidebar.tsx:148` 的 nav 与 `App.tsx:171` 的路由门都读这份陈旧缓存。装/卸一个声明入口的 pack 后，入口与路由要**整页刷新**才变。

后果：这个 seam 对用户表现为「装了没反应」，直到手动刷新；知识库如此，memory/zhiyu 接上后同样如此。这是一个可复现、直接影响用户所要求的「特殊 packs」体验的缺陷。

## What Changes

- **安装态变化后，客户端 MUST 在不整页刷新的情况下重新取得 resolved layout**。最少做到：pack 安装、卸载、导入（以及 bundle 导入）成功后，客户端重新拉 `/api/config` 并让依赖 `resolvedLayout` 的组件重渲染。
- **实现位置二选一，由实现决定**：① 在 `App.tsx` 既有的 `catalog_changed` 处理里补一次 layout 重拉（`refreshAppConfig()`）（服务端已广播，天然覆盖其它标签页）；② 在 `web/src/lib/packs-api.ts` 的 install/uninstall/import 成功回调里调 `refreshAppConfig()`。二者都行；要求是「同一会话内无需手动刷新」。
- **不改变服务端 layout 派生**：`server/layout.js` 每次请求都从 `installed_packs` 现算，服务端本就新鲜；本变更只修客户端陈旧缓存。
- **可见性要求的可检化**：验收必须能证明「调用安装后，未刷新页面时 `resolvedLayout.declared` 与服务端一致」。

## Capabilities

### New Capabilities

- `declared-surface-freshness`：pack 安装态变化后，客户端所见的 resolved layout（含 `declared`）MUST 在同一会话内刷新，nav 入口与前端路由挂载 MUST 反映新的安装状态，不得要求整页刷新。

### Modified Capabilities

（无。）

## Impact

- `web/src/hooks/useAppConfig.ts`：可能新增一个显式刷新入口或事件监听（`loadAppConfig` 已导出，优先复用）。
- `web/src/App.tsx`：`catalog_changed` 处理补 layout 重拉（方案①）。
- 或 `web/src/lib/packs-api.ts`：install/uninstall/import 成功后重拉（方案②）。
- 测试：web 单测/ e2e 一条——安装（或声明集变化）后不 reload，侧栏出现入口、路由可进；卸载后消失。
- 无服务端改动，无数据迁移。

## Assumptions

- `catalog_changed` 在安装/卸载时确实发出（已在 `routes/packs.js:539` 核实）；若某些卸载路径未广播，实现须补广播或用方案②兜底。
- 重拉走 `loadAppConfig` 的默认 1500ms 预算：`AbortSignal.timeout(0)` 会**立即中止**（已实测），传 0 等于永远失败。失败时保留默认/上次布局、不阻塞 UI——与既有启动行为一致。
