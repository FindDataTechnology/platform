# Tasks

## 1. 原生 App 待办徽标

- [ ] 1.1 新增 `useInboxWaiting()`（复用 core `fetchInbox`，60s 轮询 + 进入 inbox 即刷，404→null）。
- [ ] 1.2 `app/src/app/(tabs)/_layout.tsx` 待办 `Tabs.Screen` 接 `tabBarBadge`（由纯函数 `inboxBadgeLabel` 给值；null/0 不显示）。
- [ ] 1.3 inbox.tsx 与徽标读同一 `fetchInbox`，确认同源。

## 2. 测试钉住

- [ ] 2.1 `app/test/` 新增纯函数测试：`counts.waiting`→徽标、过期不计、404/未知→无徽标（不显示 0）。
- [ ] 2.2 负例：把 waiting 设 0 时徽标不渲染「0」。

## 3. spec 对齐

- [ ] 3.1 本 change 的 `mobile-app` delta 改正正文 tab 顺序为「对话/待办/定时/资源/智语」并补徽标派生与缺席不显示假计数两个 scenario。
- [ ] 3.2 archive 时同步把主 spec 的 Purpose「三 Tab（对话/定时/资源）」改为「五 Tab（对话/待办/定时/资源/智语）」。

## 4. 验证链

- [ ] 4.1 `openspec validate wire-mobile-gaps-found-in-audit --strict` 通过。
- [ ] 4.2 GitHub 公开仓：`app-e2e` gates + `app` 单测绿；真机/模拟器（nightly 后）看到待办 tab 徽标 = web 同一数字。
