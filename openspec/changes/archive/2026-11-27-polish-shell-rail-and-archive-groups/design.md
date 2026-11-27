# Design

## D1 折叠态 = 图标轨，悬停浮层，不挤压内容

折叠后 `App` 的桌面轨容器固定占 56px（`w-14`），`Sidebar` 以 `collapsed` 模式渲染
（品牌、导航图标、状态点、设置/定制两个图标；不渲染 family 分组标题与会话区）。
鼠标进入 / 键盘焦点进入时，侧栏在同一个绝对定位容器内以 240px 浮层展开（`z-40`，
带阴影），移出或失焦收起；内容列宽度始终不变。

常驻态（未折叠）与今天一致：占位 240px，`Sidebar` 全量渲染。

`localStorage["sidebar.collapsed"]` 仍是唯一持久化键；`Ctrl/Cmd+B` 仍切换它。

取舍：不做「逐 family 的轨内子菜单」。轨态把全部可见导航项平铺为图标（nav 区本来就可滚动），
`title` 提供标签；展开浮层后用现有分组结构。这样不需要第二套导航树。

## D2 删除内容区的浮动恢复钮

图标轨的头像区自带 `PanelLeftOpen`（钉住）按钮，折叠态的恢复入口在轨内；
`App` 里那个 `absolute left-2 top-2` 的 `nav-expand` 按钮删除——它压住 `PageShell`
标题的第一个字（桌面端 `md:pl-6`，按钮覆盖 x≈8–36px）。

## D3 智语：已结束折叠组

`GET /api/zhiyu/rooms` 仍返回全部房间（服务端不改）。前端按 `status` 切成两组：
进行中平铺；已结束渲染为一个 `aria-expanded` 的折叠头（chevron + 「已结束（N）」），
默认收起，展开后沿用同一行组件。零房间的空态文案不变；只有已结束房间时不显示
「还没有空间」。

## D4 团队：已归档折叠组 + 状态胶囊

- 左栏列表：非归档团队按现有顺序平铺；归档团队收进列表底部的折叠组
  （「已归档（N）」，默认收起），行样式沿用现有卡片，徽章为 `STATE_STYLES.archived`。
- 管理表：非归档行保持现状；归档行放进独立的可折叠 `<tbody>` 段（分隔行可点，
  `aria-expanded`），默认收起。归档行不再提供暂停/恢复按钮（终态）。
- 状态列：`f.state` 原文替换为 `t("fleets.state.<state>")` + `STATE_STYLES[state]` 彩色胶囊。
  `STATE_STYLES` 从 `FleetsPage.tsx` 提到 `components/fleet/stateStyles.ts`，两处共用，
  避免 FleetsPage ↔ TeamsManagementView 的循环依赖。
- 综合看板口径不变：`agent-teams-overview` 规定聚合「全部」团队，已归档仍计入卡片与汇总条。

## D5 验收边界

本机只有 8GB，按工作区约束不跑 web 构建、不跑 Playwright；本改动的可执行验证为
`npx tsc --noEmit`（web 树）与 `openspec validate`。视觉与交互（悬停展开、折叠组）
留给 CI 的 web e2e 与出片后的真机核对。
