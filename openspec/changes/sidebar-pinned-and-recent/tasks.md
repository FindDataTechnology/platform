# Tasks

## 1. 折叠轨：悬停不再展开

- [x] 1.1 `App` 删除 `railOpen` 与 hover 处理，折叠态固定 56px
- [x] 1.2 轨态图标保留 `title`/`aria-label`；钉住钮与 Ctrl/Cmd+B 仍是唯一展开入口
- [x] 1.3 更新 `e2e/sidebar-collapse.spec.js`：hover 断言改为「不展开」

## 2. 置顶：数据与服务端

- [x] 2.1 `db.js` migration 134：`chat_sessions.pinned_at` + 索引；列表 SELECT 带出 `pinnedAt`；新增 `setChatSessionPinned`
- [x] 2.2 `chat-history.js` 透传 `pinnedAt` 并导出 `setSessionPinned`
- [x] 2.3 `PATCH /api/chat-history/sessions/:id`（{pinned} 布尔校验 + owner 门）
- [x] 2.4 `SessionMeta` 增加 `pinnedAt`

## 3. 会话区：置顶 + 最近 / 按项目

- [x] 3.1 会话区模式状态（localStorage `sidebar.sessionGroup`，默认 recent）+ 头部两态切换
- [x] 3.2 recent 模式：置顶分组（可折叠）+ 最近列表（前 15 + 显示更多）
- [x] 3.3 project 模式保持现有分组；搜索在两种模式一致
- [x] 3.4 `ChatSessionMenu` 增加置顶/取消置顶（写失败显示错误，成功后刷新列表）
- [x] 3.5 5 份 locale 增加 `sidebar.pinnedGroup/recent/recentShort/projectShort/groupBy` 与 `sessionMenu.pin/unpin/pinFailed`

## 4. 验证

- [x] 4.1 `npm run typecheck`（web）通过
- [x] 4.2 `openspec validate sidebar-pinned-and-recent --strict` 通过
- [x] 4.3 新增 `e2e/sidebar-pinned-recent.spec.js`（置顶/取消/模式切换）
- [ ] 4.4 出片上产后 in-pod 实证新包与置顶链路
