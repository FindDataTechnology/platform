# Design

## Context

见 `proposal.md`「Why」。设计要接住的既有事实（读代码得到）：

- 壳是手写 React，不是 dsh 的 slot 体系：导航区在 `web/src/App.tsx:380-386` 是两段定宽 `div`（`w-[240px]` / `w-14`），状态只有一个布尔 `navCollapsed`（`App.tsx:167`），持久化键 `sidebar.collapsed`（`App.tsx:169`）。below-md 抽屉、浮标按钮、`navOpen` 已是独立通道。
- 契约写在 `openspec/specs/app-navigation/spec.md`「The desktop navigation rail is collapsible」：两态、hover 只出 tooltip、**并明文规定 shell 不得渲染悬在内容区上的浮动再展开按钮**。
- e2e 有三条钉住这个形状：`sidebar-collapse.spec.js`（pin/collapse/hover/持久化）、`nav-collapse.spec.js`、`narrow-drawer.spec.js`。
- 页内辅助列各自为政，没有共享 hook：`PackMarketView.tsx:399`（`lg:grid-cols-[16rem_minmax(0,1fr)]` + sticky 左栏）、`PackDetailPage.tsx:359/646`（44 + 64 双 sticky）、`KnowledgeWorkspace.tsx:221`、`chat-kit/PlanPanel.tsx:94`、`AgentStudioPage.tsx:1201`、`zhiyu/RoomRoster.tsx:117`、`studio/DocumentLibrary.tsx:83`、`fleet/TeamProfileRail.tsx:49`。
- `PackMarketView` 已有 `layout: "row"|"tile"` 与 `filters: "top"|"rail"` 两个契约（由 `overhaul-facet-shell-ia-and-space` 留下），壹座用 row+top，facet 用 tile+rail。
- 宽度帽集中在 `PageShell` 的 `bodyClassName`：`mx-auto w-full max-w-4xl/5xl`（`BoardsPage`、`FleetConsolePage`、`Inbox`、`Models`、`AppCenter`、`Zhiyu`、`Tuning`）。`PackDetailPage` 正文另有 `max-w-[64ch]`。

## Goals / Non-Goals

**Goals**

- 三态导航只改一个状态机，不引入第二套壳。
- 辅助列收合是**一条共享契约 + 一个 hook**，不是每个页面各写一份 CSS。
- 画布面铺开 = 删掉 `bodyClassName` 的帽，不动组件内部结构。
- 市场铺开复用既有的 `tile` 形状，只把固定 4 列改成自适应列数。

**Non-Goals**

- 不做 dsh dockkit 式的拖拽分栏 / 自由浮动面板（那是另一层能力，且与手写壳不兼容）。
- 不做每页用户自定义宽度（像素级 resize），只做「开 / 关」。
- 不改 below-md 抽屉行为，不改 Settings 模态。
- 不引入 `@deepseek-ai/dsh-client-ui-layout` 等 dsh 包。

## Decisions

### D1 — 导航状态从布尔改为三值枚举，持久化键保留兼容

`navState: "expanded" | "icon" | "hidden"`，持久化键沿用 `sidebar.collapsed`，值扩为 `"expanded"|"true"|"hidden"`（旧值 `"true"` 读作 icon，`null`/其他读作 expanded），迁移是读侧兼容，不需要写迁移。

- 备选：新键 + 双写。否决——旧键的语义（true = 收）恰好能扩展成三值，双写会让「哪个是真源」重新变成问题。
- 备选：继续布尔 + 独立 `hidden` 键。否决——两个布尔表达三态必然会写出非法组合，判据数量翻倍。

控件位置：header 的 collapse 按钮（`nav-collapse`）在 expanded 时收成 icon，在 icon 态变成 hide 控件（`nav-hide`），在 hidden 态不渲染——hidden 时的唤回控件在内容区左上角（`nav-recall`），与 below-md 的 `nav-drawer-open` 同位置同视觉。**这一条推翻了 `app-navigation` 原有「shell 不得渲染浮动再展开按钮」的条款**，所以 delta 里把它改写成「恰有一个唤回 affordance 且页头预留其位置」——这是本 design 唯一触碰既有契约的地方，写在这里以便评审。

- 备选：hidden 态用 hover 边缘唤回（edge hover）。否决：不可发现，且在触控板上会误触。

### D2 — 辅助列用一个 ~30 行的 hook 统一，不抽象成组件

```ts
useCollapsibleRail(key: string): { collapsed: boolean; toggle(): void }
```

- 读 `localStorage["rail.collapsed.<key>"]`，`useState` 惰性初始化 + 写入副作用；
- key 是页面自取的稳定 slug（`market`, `pack-detail`, `plan`, ...），不是路由全路径——同一面在不同 pack 之间应共享选择；
- 页面自己决定布局（grid 列定义、`hidden` 或 flex basis），hook 只给状态。

被否方案：做一个 `<Rail>` 组件包住列。否决——每个面的列是 grid 列定义的一部分（`lg:grid-cols-[16rem_1fr]`），包成组件要传 `columns`/`breakpoint` 之类，等于把 CSS 变成 API；hook 是这条需求的最小形状。

宽度变化不需要动画（与 dsh 的「drag 无 transition」一致；瞬间重排更诚实，也不触发滚动锚点问题）。

### D3 — 画布面铺开 = 删帽，散文面在正文元素上保留 measure

`PageShell` 不动。各页 `bodyClassName` 去掉 `max-w-*`；`PackDetailPage` 的正文容器已经是 `max-w-[64ch]`，保持不动——它的帽在**正文元素**上而不是页面壳上，这正是「散文保留 measure」的正确位置。

- 备选：给 `PageShell` 加 `measure?: "prose" | "canvas"` 自动加帽。否决：帽的正确落点是正文元素（详情页三栏里只有中栏要 measure），壳层无法知道；加这个 prop 会把「帽放哪」变成壳的猜测。

### D4 — 市场网格从固定列改为 `auto-fill minmax()`，tile 形状复用

`tiled` 的类从 `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4` 改为 `grid-cols-[repeat(auto-fill,minmax(18rem,1fr))]`（窄容器自然退化为 1 列）。壹座 `AgentMarketPage` 传 `layout="tile"`；`filters` 保持 `"top"`（壹座现有形状），但分面块在宽屏（`lg` 以上）改走可关闭的 rail 以兑现「收起后吃满」。

- 备选：只把 tile 加进壹座，rail 不动。否决——提案里用户点名的痛点就是「左侧永久预留」，壹座的分面条在 top 形态下不占列宽，但 `lg` 以上若仍是 top，收合契约就没有落点；折中是 top 形态保留、分面块整体接 hook 可折叠（收起后只剩搜索行）。
- 卡片高度不等（不同描述行数）时用默认 `items-start`，不做等高网格。

### D5 — 取消帽与列收合的验收靠布局断言，不靠截图

新断言：`hidden` 态内容区 `clientWidth` 等于视口宽（减去滚动条）；收合 rail 后网格列数增加。两者都能在 Playwright 里量 `getBoundingClientRect`，与既有的 `chat-layout.spec.js` 同一手法。

## Risks / Trade-offs

- **改既有导航契约会撞 e2e 与文档** → 三条 spec 文件（`sidebar-collapse`/`nav-collapse`/`narrow-drawer`）按三态更新；`app-navigation` delta 已经整块替换该 requirement，archive 时不会丢 scenario（已用 `openspec validate` 验过）。
- **hidden 态下「导航不可见」的可发现性** → 靠 `nav-recall` 常驻 + ⌘B + `g` 前缀跳转三条路径，且页头为它对留 gutter，避免盖住标题（这正是原来那条禁令想防的问题）。
- **网格 `auto-fill` 让卡片变窄，长标题截断** → `minmax(18rem,1fr)` 的下界按现有 row 卡片的可读宽度取（现 row 卡片宽度约 640px 的两列等价格点），并在收合/展开时不做动画避免重排抖动。
- **一次性改 8 处辅助列会把 diff 摊太开** → tasks 分两批：第一批只做市场（rail + tile）与详情页章节导航；其余列在第二批按清单纳入，每处一行 hook 调用 + 一处列定义改动。
- **`PackMarketView` 同时被 facet 壳使用** → facet 已传 `tile`+`rail`，改 `auto-fill` 对它是纯收益；不新增 prop，facet 无需改动。

## Migration Plan

1. 导航三态合并（`App.tsx` 一个文件）+ spec delta + e2e 更新，单独可回滚。
2. `useCollapsibleRail` + 市场分面栏与详情页章节导航接入。
3. 画布面去帽（逐页删 `max-w-*`，每页一行）。
4. 第二批辅助列（plan / knowledge / studio / roster / library / team profile）逐个接入。
5. 回滚：三态是纯前端状态，回滚即恢复两态代码；无数据迁移、无服务端改动。

## Open Questions

- 第二批辅助列里，`PlanPanel` 与 `zhiyu/RoomRoster` 是**聊天/房间内**的列，收合后聊天宽度变化会影响消息行宽与既有 e2e 断言；是否把这两处推迟到独立 change，待第一批真机走查后再定。
