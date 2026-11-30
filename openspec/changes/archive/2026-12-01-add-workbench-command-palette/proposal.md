# Proposal

## Why

壹座 是一个 15 个导航去处、43 条路由的工作台，但**只能靠导航到达**：想去哪得先记得它落在"知识/构建/运行/接入"哪一族的哪一屏；"新建对话 / 建团队 / 开房间 / 建文档"分散在各面各自的按钮里。真实使用路径其实是"我心里想要什么就去做"（对话、副驾、建房），而不是"去某个页面"。缺一个**意图优先入口**，是 壹座 交互上最高杠杆的缺口（全仓 grep：无 command palette / quick switcher）。

导航族模型本身是合理的，本变更**不改族结构**——命令面板只是其上的一层索引+动作入口。

## What Changes

- 新增 **⌘K / Ctrl-K 全局命令面板**：一个浮层，模糊检索
  - **跳转**：全部导航面（`NAV_SURFACES`）+ 设置分区（`SETTINGS_SURFACES`），按族分组呈现；
  - **动作**：新建对话、新建文档、建团队/空间（跳对应面并触发其新建）、打开设置等"意图"项；
  - **对象跳转**（数据在则出，懒加载渐进并入）：最近会话 / 房间 / 文档 / 舰队，直接落到该对象所在面；走既有轻列表接口（`/api/zhiyu/rooms`、`/api/documents`、`/api/fleets`），不新增搜索重接口，短缓存避免逐键请求。
- 键盘优先、可访问（combobox + listbox 语义），一盏蓝灯的既有纪律。
- 复用现有注册表（`packages/core` 的 `NAV_SURFACES`/`NAV_FAMILIES`/`SETTINGS_SURFACES`）派生列表，**不新增后端枚举面**。
- 无第二强调色；数据缺失/未登录时降级为"只有导航+动作"，不空转。

## Capabilities

### New Capabilities

- `workbench-command-palette`: 全局命令面板——一个键盘可达的浮层，把"去哪个面 / 做什么动作 / 找哪个对象"收敛到一个意图入口，列表由既有导航/设置注册表派生，不新增后端面。

## Impact

- 代码：新增 `web/src/components/CommandPalette.tsx`（浮层 + combobox）+ 在 `App` 壳层挂全局 ⌘K 监听；复用 `packages/core` 注册表；动作项复用各面既有路由/状态触发（如 `copilot-dock:open`、`zhiyu` 新建路由）。i18n 文案。
- 规格：新增 `workbench-command-palette`；不改 `app-navigation` / `sidebar-nav-families`。
- 不变：导航族结构、各面路由、后端接口、权限（面板只呈现当前用户在各注册表已可见的面）。
