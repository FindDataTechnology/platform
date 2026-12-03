# Proposal

## Why

壹座的每一张工作面都在**永久**丢掉左侧一条空间，而且丢三次：全局导航轨（md+ 最窄也有 56px 图标轨，永不归零，`web/src/App.tsx:380`）、各页自己写的 sticky 辅助列（`PackMarketView` 的 16rem 分面栏、`PackDetailPage` 的 44+64 双栏、`KnowledgeWorkspace` 的 240px、`PlanPanel` 的 300px、`AgentStudioPage` 的 80）、以及一批画布面再把剩余宽度用 `max-w-4xl/5xl` 帽住（`BoardsPage`、`FleetConsolePage`、`Inbox`）。三处叠加的结果是：宽屏上真正属于内容的空间常常不足一半，而用户没有任何一处可以「把这片空间全部还给我」。

素材市场是这个问题最贵的一处：它是唯一同时被人和 AI 消费的封面，`PackMarketView` 在壹座用的是 `layout="row"` + `filters="top"`，也就是**一列纵向长条**——822 张卡片的目录在宽屏上依然是一条窄带，读者要滚过几十屏。dsh 自己的 Web 壳把这件事做成了规则而不是个案：辅助面是**可关闭的轨道**，折叠态「costs the conversation nothing」，内容永远保有整片空间。

## What Changes

- **导航轨增加第三态「隐藏」**：md+ 下 expanded(240) → icon(56) → hidden(0)。隐藏态在内容区左上角留一个最小的唤回控件（与 below-md 抽屉按钮同一个取用习惯），⌘B 从隐藏态直接回 expanded。选择按浏览器持久化。**（改既有契约：`app-navigation` 现在规定折叠只到 56px，且禁止内容区浮动唤回按钮——两处都要改）**
- **辅助列可关闭**：新增一条共享契约与一个小 hook——页内 sticky 辅助列（分面栏、章节导航、计划面板、资料库、检查器）默认展开、可一键收起、按面记住选择；收起时内容吃满整行。第一刀落在素材市场的分面栏与 pack 详情页的章节导航，其余列按同一 hook 纳入（清单见 tasks）。
- **画布面不再帽宽**：列表/看板/控制台/市场这类「读者扫的东西」去掉 `max-w-*`；只有散文正文（pack 详情正文、分享页）保留可读行宽（`max-w-[64ch]` 一类）。
- **素材市场按宽屏铺开**：壹座市场从单列 row 改为 tile 网格，并用 `auto-fill minmax()` 让列数随宽度继续增长（不是停在 4 列）；分面栏改为可关闭轨道。

## Capabilities

### New Capabilities

- `surface-space-ownership`: 内容区的空间归属——辅助面是**可关闭的轨道**而不是永久预留列；画布面按可用宽度铺开、只对散文保留可读行宽；每条面记住自己的收起选择。承载「用户定义整片空间」这一段系统行为。

### Modified Capabilities

- `app-navigation`: 桌面导航轨由两态（240/56）扩为三态（240/56/0）；隐藏态的唤回方式与被禁止的「浮动按钮」条款需要重新划界。

## Impact

- **代码/仓**（`paas`，前端为主）：
  - `web/src/App.tsx` — 导航三态状态机 + 持久化键取值 + 隐藏态唤回控件。
  - `web/src/hooks/use-collapsible-rail.ts`（新增，~30 行）— localStorage 驱动的辅助列开合。
  - `web/src/components/packs/PackMarketView.tsx` — `filters="rail"` 改可关闭；`layout="tile"` 网格改 `auto-fill minmax()`；`web/src/pages/AgentMarketPage.tsx` 传 `layout="tile"`。
  - `web/src/components/packs/PackDetailPage.tsx`、`web/src/pages/BoardsPage.tsx`、`web/src/pages/FleetConsolePage.tsx`、`web/src/pages/InboxPage.tsx` — 去掉 `max-w-*` / 辅助列接入 hook。
  - 其余页内列（`KnowledgeWorkspace`、`PlanPanel`、`AgentStudioPage` 检查器、`RoomRoster`、`DocumentLibrary`）— 同一 hook 的第二批，tasks 里逐条列出。
- **测试**：`e2e/sidebar-collapse.spec.js`、`e2e/nav-collapse.spec.js`、`e2e/narrow-drawer.spec.js` 需要按三态与新唤回控件更新；新增一条「隐藏态内容吃满」的布局断言。
- **i18n**：新增隐藏/唤回的按键文案（五语）。
- **依赖**：无新增 npm 依赖；不引入 dsh 的 `ui-layout` 包（我们的壳是手写 React，借规则不借包）。
- **非目标**：不做拖拽分栏/自由面板布局（dsh dockkit 级），不做每页用户自定义宽度；这些留给后续 change。
