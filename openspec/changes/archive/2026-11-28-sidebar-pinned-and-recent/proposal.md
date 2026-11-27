# Proposal

## Why

图标轨在鼠标只是掠过左边缘时会瞬间展开整块面板，盖住内容且没有意图判断；会话区只有「按项目」
一种组织方式，缺少 Codex 那样的置顶与最近入口，常用会话要按项目翻找。

## What Changes

- 折叠侧栏**取消悬停自动展开**：图标轨保持 56px，悬停只出该图标的本地化 tooltip；
  展开是显式动作（轨内钉住钮 / Ctrl/Cmd+B）。pending 中的「悬停展开」契约被本 change 取代。
- 会话区增加**置顶 + 最近**：置顶会话在最上（可折叠），其余按最近更新排序（分页展开）；
  头部提供「最近 / 按项目」两态切换，按项目模式即今天的 workspace 分组。
- pin 落服务端（`chat_sessions.pinned_at`），行菜单新增「置顶 / 取消置顶」。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `app-navigation`: 折叠轨的悬停行为从「自动展开浮层」改为「tooltip + 显式展开」。
- `sidebar-workspaces`: 会话区新增「最近 / 按项目」分组模式，最近为默认。
- `chat-history`: 新增会话置顶（持久化 + 写路由 + 列表字段）。

## Impact

- `db.js`（migration 26 + 列 + setter）、`chat-history.js`、`server/routes/chat-history.js`
- `packages/core/src/types/ws.ts`（SessionMeta.pinnedAt）
- `web/src/App.tsx`、`web/src/components/Sidebar.tsx`、`web/src/components/ChatSessionMenu.tsx`
- 5 份 locale、`e2e/sidebar-collapse.spec.js`、新增 `e2e/sidebar-pinned-recent.spec.js`
