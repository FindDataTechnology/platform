# 设计：壹座副驾去重与 dock 缩放

## Context

- `paas/web/index.html` 一行 loader（`data-line="yizuo" data-open="0"`），无路由条件。
- `WanxingCopilotHost`（`web/src/components/WanxingCopilotHost.tsx`）只挂 `context()` 与
  `pushContext()`，不渲染节点，也不控制显隐。
- 原生对话入口的分布（读 `App.tsx` 路由表与 `CopilotDockTrigger` 挂载点）：
  - `/chat/:sessionId?` —— 整页对话；
  - `/zhiyu`、`/zhiyu/:roomId` —— 房间对话；
  - `/boards/:line`、`/fleets`、`/fleets/:fleetId`、`/agents?tab=market`、`/packs`
    —— 页面头部挂 `CopilotDockTrigger`，点开即 `CopilotDock`（带线上下文的第二对话）。
- `CopilotDock` 面板写死 `h-[70vh] w-[min(420px,92vw)]`。

## Goals / Non-Goals

**Goals**：用户在任一面看到至多一个对话入口，且那个入口对该面是有用的；dock 能放大。

**Non-Goals**：不改萬星 loader/widget；不改 `/chat` 的流式（`chat-streaming` 能力已覆盖）；
不合并 `CopilotDock` 与主对话的运行时（那是 iframe 隔离的既有设计，`useChatStore` 是
模块单例，合并需要重构 store）。

## Decisions

### D1 退场由宿主改 DOM 完成

`copilot.js` 把 iframe `appendChild` 到宿主 `document.body`，带
`data-wanxing-copilot="<slug>"`。宿主对它有完全控制权：`style.display = "none"` 即可
退场，不卸载（保 widget 内会话与匿名/访客票，来回切面不掉状态）。

不新增 `visible()` 钩子：要改萬星 loader、跨仓发版、写兼容分支，收益与宿主改 DOM 相同。

### D2 判定函数独立成纯模块

`web/src/lib/copilotSurfaces.ts` 导出 `shouldMountWanxingCopilot(pathname, search): boolean`，
规则（退场 = false）：

```
/chat          退场
/zhiyu*        退场
/boards/*      退场
/fleets*       退场
/packs         退场
/agents?tab=market|agents|"" 退场
/login         退场
其余            在场
```

与 `CopilotDock` 内的 `lineForLocation` / `isMarketTab` 用同一口径，但不 import 它
（那个模块拖进 `@platform/core` 与 store，判定函数要能被单测无副作用地加载）。两处
口径若漂移，由单测暴露：用例直接枚举 `CopilotDockTrigger` 的挂载路由。

### D3 显隐在 `WanxingCopilotHost` 内完成，观测器兜底

- `useEffect` 依赖 `location.pathname + search`：求值 → 对
  `document.querySelectorAll("iframe[data-wanxing-copilot]")` 逐个设
  `style.display`。
- 同时建一个 `MutationObserver`（`childList` on `document.body`），对新节点里命中的
  iframe 立即应用同一规则——loader 是 `defer` 且要先 fetch 绑定，首帧时 iframe 通常
  还不存在。
- 卸载时 `disconnect()`，并把 iframe 的 `display` 复位为 `""`（离开该页/热重载不留
  残留）。

**为什么用 `display` 而不是 `visibility`/`opacity`**：收起态 iframe 只有 80px 高，
但它是 `position:fixed` 的透明文档，`visibility:hidden` 仍会吃掉那一角的点击。
`display:none` 才是真正不占交互。

### D4 dock 缩放同样用原生 CSS

`resize: both; overflow: hidden`，尺寸上限 `max-width: 92vw`、`max-height: 92dvh`。
表头「放大/还原」切换 class；尺寸写 `localStorage["platform.copilotDock.size"]`。

不做路由跳转式放大（`/chat` 是另一个会话载体，跳过去丢上下文）。

## Risks / Trade-offs

- **判定漏新面** → 新增带原生对话入口的页面时忘了把它加进退场表。缓解：判定模块
  的注释里点名「与 `CopilotDockTrigger` 挂载点同源」，并在单测里断言当前已知的五个面。
- **`/agents` 各 tab** → 只有市场 tab 挂 dock。非市场 tab（技能/应用）也退场是**有意**
  的简化：同一个 URL 前缀下时而有时而没有对话入口，比一直有更让人困惑；这些页面用
  萬星问答产品问题同样没坏处——所以 `/agents` 只在市场 tab 退场，与 dock 一一对应。
- **iframe 仍在内存** → 隐藏但不卸载，控制台/聊天页仍有一条到萬星的 iframe。它不渲染、
  不接点击、不发请求（widget 只在用户发送时请求）。

## Migration Plan

单仓前端镜像，随 `paas` 常规出片。回滚 = 回滚镜像。无数据迁移。

## Open Questions

无。
