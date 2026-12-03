# Design

## Context

`AppConfig`（含 `resolvedLayout` 与其中的 `declared`）放在 `web/src/hooks/useAppConfig.ts` 的模块级 store 里，用 `useSyncExternalStore` 供所有组件读。唯一写入点是 `loadAppConfig()`；启动时 `main.tsx:31` 调一次。服务端 `/api/config` 的 layout 每次都从 `installed_packs` 现算，所以陈旧完全在客户端。

## Decisions

### D1 用既有广播 + 既有刷新入口，不造新的状态通道

服务端安装/卸载已广播 `catalog_changed`（`routes/packs.js:539`），客户端 `App.tsx` 已监听它并做 `listCacheInvalidate("catalog")`。最小改法是在同一个处理器里补一次 `refreshAppConfig()`：复用已有的 `loadAppConfig` 导出、复用已有的广播、天然覆盖「别的标签页装了包」的情形。不新增 websocket 消息类型。

### D2 备选（若某些路径不广播）：在 packs-api 成功回调里刷新

`web/src/lib/packs-api.ts` 的 `installPack`/`uninstallPack`/导入函数是所有安装入口的共同通道（DomainGuide、FirstResultGuidance、MyPacksView、PackDetailPage、PackDraftsView、FleetTemplateWizard 都经它）。在这些函数成功返回后调 `refreshAppConfig()` 能保证「本客户端一定刷新」，但覆盖不到其它标签页。实现二选一即可；若 D1 与 D2 都做，需避免重复请求（`loadAppConfig` 幂等，重复无害）。

### D3 不把 layout 刷新塞进每次 `catalog_changed` 的渲染路径

`catalog_changed` 由多种变更触发（云端 catalog 编辑等）。一次额外的 `/api/config` GET 很便宜，但实现应避免在事件处理器里同步阻塞 UI；`loadAppConfig` 本身吞错误、不阻塞，直接 `void refreshAppConfig()`（默认 1500ms 预算）即可。注意 `AbortSignal.timeout(0)` 会立即中止——不要传 0。

## Risks / Trade-offs

- **刷新风暴**：若某段时间 `catalog_changed` 高频，会带来等量 `/api/config` 请求。可接受（只读、轻量）；若实现发现明显抖动，可加 100-250ms 去抖，但不得因此漏掉安装后的那次刷新。
- **旧服务端**：`resolvedLayout.declared` 缺失时读取为 `[]`，不报错——保持既有降级。

## Test Plan

- 单测：模拟 `catalog_changed`（或直接调用安装 api mock 成功）后，断言 `loadAppConfig` 被调用、`resolvedLayout.declared` 更新。
- e2e（hermetic）：以声明集变化模拟安装——改变下发的 `resolvedLayout.declared` 后触发刷新，断言不 reload 页面时侧栏入口出现/消失、路由可进/不可进。
- 真机：装/卸 `packs/knowledge`（或 memory/zhiyu）各一次，不手动刷新，观察入口即时变化。
