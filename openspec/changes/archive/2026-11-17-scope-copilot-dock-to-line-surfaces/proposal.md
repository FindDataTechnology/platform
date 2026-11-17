# 把副驾 dock 的入口收回到有线上下文的面上

## Why

壹座现在有两个「副驾」浮窗，而且都在左下/右下角同时出现：

- 右下角 = 万星跨线副驾（`copilot.js`，`data-line="yizuo"`），对话入口，身份/额度归万星；
- 左下角 = 壹座原生 `CopilotDock` 的全局 FAB，11-17 为避开万星 iframe 的 `z-index:2147483000`
  从右下挪到左下（`41e91146f`）。

用户第一反应是「怎么有两个驾驶舱」。挪到左下只解决了点击被遮挡，没解决三个真正的问题：

1. **两个外观一样的圆钮，名字都叫「副驾」**，用户无法分辨哪个是对话、哪个是设置；
2. **左下角压在侧栏底栏上**：FAB（`left 20–68 / bottom 20–68px`）与侧栏 footer
   （`y 12–44px`）重叠，展开后面板 420px 宽把 240px 侧栏遮掉 70%——打开副驾就丢导航；
3. **`CopilotDock` 在绝大多数页面上是无源之水**：它只有 `/boards/:line`、`/packs`
   （facet）、`/fleets*`（fleets）三处能解析出线，其余页面开会话等于在主对话旁边
   再开一份没有上下文的聊天。

同时万星的 loader 标签没写 `data-open`，而 `copilot.js` 里 `OPEN = data-open !== "0"`
默认开——用户一进页面就是 420×640 的展开面板，这是「压迫感」的主要来源。

## What Changes

**① `CopilotDock` 的入口从全局悬浮改为页面内按钮**

- 删除 `fixed bottom-5 left-5` 的全局 FAB；新增 `<CopilotDockTrigger />`（触发
  `window.dispatchEvent(new Event("copilot-dock:open"))`，与既有 `fleets:selection`
  同一条 CustomEvent 车道）。
- 只在**本来就有线上文**的三个面上挂触发器：`/boards/:line`（`PageShell` actions）、
  `/packs` 与 `/agents?tab=market`（市场头部行）、`/fleets` 与 `/fleets/:id`（舰队页头部）。
- 线的解析逻辑（`CopilotDock` 的 route → boardLine 映射、`/api/boards/:line/copilot`
  与 `/api/fleets/copilot` 解析、preset 注入与关闭恢复）**零改动**。

**② dock 面板不再遮挡侧栏**

- 面板定位由 `left-0` 改为贴侧栏右缘（`md:left-[240px]`，折叠时 `md:left-0`），
  与 App 的 `navCollapsed` 状态联动。

**③ 万星副驾默认收起**

- `web/index.html` 的 loader 标签加 `data-open="0"`：首屏只有 48px ✦ 圆钮，
  点击才展开。

**④ 规格与文档对齐实现**

- `openspec/specs/web-chat-ui` 的「全局副驾入口与独立会话」要求改写为
  「入口在有线上下文的面上」，并删掉与实现矛盾的「在右侧呈现 dock」表述。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `web-chat-ui`：重写「全局副驾入口与独立会话」为「副驾入口随线上文挂载」，
  补充 dock 不遮挡导航、万星 widget 默认收起两条行为；「跨线副驾与 CopilotDock 的
  职责边界」补一条入口位置的判据（不再靠位置分辨，靠所在面分辨）。

## Impact

- **代码**：`web/src/components/CopilotDock.tsx`（入口外移 + 面板定位）、
  `web/src/pages/BoardsPage.tsx`、`web/src/components/packs/PackMarketView.tsx`、
  `web/src/pages/FleetsPage.tsx`（各挂一个触发器）、`web/src/App.tsx`（传 `navCollapsed`
  或改由 dock 自行读 DOM，二选一）、`web/index.html`（`data-open="0"`）、
  `web/src/locales/{zh-CN,en-US}/common.json`（`packs.market.assistantHint` 不再说
  「右下角」，新增触发器文案）。
- **测试**：`e2e/copilot-dock.spec.js`、`e2e/fleet-hub.spec.js` 的 `copilot-fab`
  testid 保留（按钮换宿主，不改名）；`e2e/action-card-turn.spec.js`「embed 内无 FAB」
  继续成立；新增一条「无线上文的页面没有 dock 入口」。
- **文档**：`docs/acceptance-criteria.md` D 节「从任意页面点击右下角 FAB」改为
  对应面的头部按钮。
- **风险**：`/chat` 首屏失去 dock 入口——这是有意的（主对话即对话入口），
  但如果有人把 dock 当「第二聊天窗口」用会有感知变化。
- **不影响**：万星跨线副驾的挂载、`context()`/`pushContext`、身份折中（D4）、
  `copilot-presets.js`、`copilot-pack-context.ts`、e2e 选定的 embed 契约。
