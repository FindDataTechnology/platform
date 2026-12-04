# Tasks

## 1. 车道集合单一真源

- [x] 1.1 在 `packages/core/src/inbox.ts` 导出 `INBOX_LANES`（全量 9 条，与 `server/owner-inbox.js` 的 `LANE_IDS` 同序；注释指明改一侧必须同步另一侧）。
- [x] 1.2 `Sidebar.tsx:664` 改为 `fetch(`/api/inbox?lanes=${INBOX_LANES.join(",")}`)`。
- [x] 1.3 `InboxPage` 的 `fetchInbox()` 改为 `fetchInbox({ lanes: INBOX_LANES })`。
- [x] 1.4 自证：`grep -rn "api/inbox?lanes=" web/src` 仅剩 Sidebar 一处（走 `INBOX_LANES`）；字面 5 车道清单已消失。

## 2. 面板「等我」去重

- [x] 2.1 `InboxPage.tsx` `nowWaiting = counts.waiting`，删除 `+ fleetsNow.open`。
- [x] 2.2 未单列「其中舰队拍板」——`/api/fleets` 的 `openDecisions` 与 `counts.waiting` 口径无法可靠拆分（owner 路由部分已计入 waiting），只保留 topDecisionId 跳转。
- [x] 2.3 `FleetsNow` 去掉 `open` 字段与求和逻辑；保留 `fleetId/topDecisionId`（「等我」卡跳转到最新舰队拍板，注释已注明用途）。

## 3. asOf 插值

- [x] 3.1 `web/src/locales/{zh-CN,en,es,fr,ja}/common.json` 的 `inbox.now.asOf` 全部改为 `{{time}}`。
- [x] 3.2 自证：`check-locales` 5 语种 OK；真机 after 待镜像上线复验。

## 4. 验收

- [x] 4.1 `test/owner-inbox-consequence.test.mjs`（7 绿）覆盖 `fleetItem` 去重口径；`nowWaiting` 直接取 `counts.waiting`，消除了相加逻辑。
- [x] 4.2 `test/inbox-lanes-single-source.test.mjs` 机检 `INBOX_LANES` 与 `LANE_IDS` 同序相等（绿）；从 core 源删掉 `notification` 一条即红——从此两侧分叉必被测试抓住。真机 ego（after）待镜像上线复验。
- [x] 4.3 真机 before 已取证：`/api/inbox?lanes=<5>` waiting=30 vs `/api/inbox` waiting=34；侧栏「待办30」、页签「等你 · 34」、面板「44 等我」；asOf 显示字面「截至 {time}」。截图 `/tmp/inbox-before.png`。
- [x] 4.4 实现 sha：`f6b195bba`（INBOX_LANES/去重/asOf）；验收测试 sha 见本条 change 的归档提交。`check-locales` 7 包 OK。
