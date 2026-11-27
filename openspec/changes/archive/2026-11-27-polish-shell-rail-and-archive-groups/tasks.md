# Tasks

## 1. 侧栏图标轨

- [x] 1.1 `Sidebar` 增加 `collapsed` / `onPin` 契约，轨态渲染钉住钮、导航图标（含 badge 圆点与 title 标签）、状态点、定制/设置图标
- [x] 1.2 `App` 桌面轨容器改为 56px 占位 + 悬停 240px 浮层（键盘路径 = 钉住钮 / Ctrl+Cmd+B），常驻态与今天一致
- [x] 1.3 删除内容区浮动恢复钮（`nav-expand`），确认 `PageShell` 标题不再被覆盖
- [x] 1.4 `Ctrl/Cmd+B` 与 `localStorage.sidebar.collapsed` 行为不变；下方 md 抽屉不动

## 2. 智语首页分组

- [x] 2.1 房间列表切成进行中 / 已结束两组，已结束为默认折叠的分组头（`aria-expanded`）
- [x] 2.2 空态只在两组皆空时呈现；补 `zhiyu.rooms.ended` 到 5 份 locale

## 3. 团队归档分组与状态列

- [x] 3.1 抽出 `components/fleet/stateStyles.ts`，`FleetsPage` 与 `TeamsManagementView` 共用
- [x] 3.2 左栏列表：非归档平铺，归档进默认折叠的「已归档（N）」分组
- [x] 3.3 管理表：归档行进独立可折叠段，归档行不提供暂停/恢复；状态列改为本地化彩色胶囊
- [x] 3.4 补 `fleets.archivedGroup` 到 5 份 locale

## 4. 验证

- [x] 4.1 `npx tsc --noEmit`（web 树）通过
- [x] 4.2 `openspec validate polish-shell-rail-and-archive-groups --strict` 通过
- [x] 4.3 记录本机不跑构建/Playwright 的验收边界，交 CI e2e 与出片后真机核对
