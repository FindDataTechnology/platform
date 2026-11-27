# Design

## D1 折叠轨：tooltip 代替自动展开

`App` 删除 `railOpen` 与 `onMouseEnter/Leave`；轨容器恒为 56px（折叠态）/240px（常驻态）。
`Sidebar` 轨态每个导航项保留 `title` 与 `aria-label`（浏览器原生 tooltip），不再渲染整块浮层。
展开路径只有两条：轨内钉住钮（`nav-rail-pin`）与 Ctrl/Cmd+B。理由：悬停即展开把「指针路过」
当成意图，且展开会盖住内容；显式展开可预测、可撤销、不打断阅读。

## D2 会话区：置顶 + 最近，另有按项目

默认 `recent`：先渲染「置顶（N）」（仅有置顶时出现，默认展开、可折叠），随后渲染「最近」
（未置顶会话按 updatedAt 倒序，前 15 条 + 「显示更多」）。头部新增两态切换
（`最近 / 按项目`），选择存 `localStorage["sidebar.sessionGroup"]`。

`project` 模式 = 现有 workspace 分组（含每组的当前会话展开、显示更多、搜索命中全展开），
不改行为。搜索在两种模式下都作用于同一个过滤后的会话集合；最近模式下搜索命中跨置顶/最近整体过滤。

置顶会话仍出现在「最近」之外独立成组，不重复渲染。

## D3 数据：`pinned_at` 列 + PATCH

- migration 26：`ALTER TABLE chat_sessions ADD COLUMN pinned_at TEXT` + 索引；
  NULL = 未置顶，时间戳 = 置顶时刻（用于组内排序）。
- `db.listChatSessions` 返回 `pinnedAt`；`chat-history.listSessions` 透传。
- `PATCH /api/chat-history/sessions/:id`，body `{pinned: boolean}`，走既有 owner 门
  （403/404 语义不变）；成功返回 `{ok, pinned}`。
- 客户端切换后 `send({type:"list_sessions"})` 刷新（与删除路径同一契约）。

## D4 菜单项

`ChatSessionMenu` 增加「置顶 / 取消置顶」行（置顶会话显示取消置顶）；写失败在菜单内
以文案显示，不静默。行菜单与头部 ⋯ 共用同一组件，因此两处入口一致。

## D5 验收

本机只跑 `npm run typecheck` 与 `openspec validate --strict`；e2e 由公开仓 CI 与出片后真机核对。
新增 e2e 覆盖：置顶后出现在置顶组、取消后回到最近、最近/按项目切换、折叠轨 hover 不再展开。
