# 首页面只留一个对话入口：萬星外向副驾在原生对话面退场，dock 可缩放

## Why

11-17 的 `scope-copilot-dock-to-line-surfaces` 解决了「两个圆钮撞在同一个角」的并排问题
（把原生 dock 的入口收成页面内按钮、把萬星 widget 改成默认收起），但没有解决**根本
重复**：萬星 widget 仍在**每一个**路由上挂着，包括那些本来就有一个能干活的对话入口的
页面。

于是用户在主对话 `/chat` 上看到：整页聊天 + 右下角一个 ✦ 圆钮，点开是另一个对话
（壹座专家，问答产品知识，身份要走萬星 popup 登录一次）。两个都能打字、都出气泡，
但一个操作本 cell 的运行时与 agent，另一个只解释产品。用户不知道该往哪写。

同样的情况出现在 `/boards/:line`、`/fleets*`、市场页（那里原生 `CopilotDock` 已经
提供带线上下文的对话）、`/zhiyu` 房间（房间自己就是对话面）。

反过来，在 `/knowledge`、`/memory`、`/apps`、`/dashboard/settings`、`/teams`、
`/machines` 这些配置面上，用户手里没有任何对话入口，而此时「这个东西怎么用、我的
额度/凭据在哪」恰恰需要有人回答——这些页面才应该是萬星外向副驾在的地方。

另外 `CopilotDock` 的面板尺寸写死 `420px × 70vh`，看板上下文一长就只能滚动，
不能放大认真看。

## What Changes

**① 萬星外向副驾按路由退场（不改 `copilot.js`，不跨仓发版）**

- `WanxingCopilotHost` 增加「本路由是否有原生对话入口」的判定，命中时把 loader 注入
  的 iframe 设为 `display:none` 并用 `MutationObserver` 兜住晚挂载的 iframe。
- 退场路由：`/chat*`、`/zhiyu*`、`/boards/*`、`/fleets*`、`/packs`、
  `/agents?tab=market`（后四处即挂 `CopilotDockTrigger` 的面）、`/login`。
- 其余路由维持现状（萬星在场、默认收起）。

**② `CopilotDock` 支持缩放**

- 面板开启原生缩放（`resize: both`），表头增加「放大 / 还原」一键切换（右侧
  `min(720px, 92vw) × 92vh`）；尺寸写 `localStorage`，下次打开沿用。
- 高度上限不超过视口，关闭后再开仍是用户上次的尺寸。

**③ 规格对齐**

- `web-chat-ui`：「壹座页面挂载萬星跨线副驾并递送本站特有上下文」补「原生对话面上
  不挂载」；「跨线副驾与 CopilotDock 的职责边界」把「两个入口并存不混淆」升级为
  「同类入口不同屏」。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `web-chat-ui`: 「壹座页面挂载萬星跨线副驾并递送本站特有上下文」——挂载范围由「任一
  页面」改为「无原生对话入口的页面」；「跨线副驾与 CopilotDock 的职责边界」——由
  「并存时视觉可区分」升级为「有原生对话入口的面上萬星不出现」；新增 dock 缩放要求。

## Impact

- `web/src/components/WanxingCopilotHost.tsx`：路由判定 + iframe 显隐 + 属性通知。
- `web/src/lib/copilotSurfaces.ts`（新）：纯函数判定（可单测）。
- `web/src/components/CopilotDock.tsx`：缩放、放大按钮、尺寸记忆。
- `web/src/locales/*/common.json`：新增文案（五个 locale 同步）。
- **不碰**：`fd-wanxing` 的 loader / widget、`/chat` 的流式（`chat-streaming` 能力
  已实现增量文本与 thinking 态，本变更不涉及对话传输）。
