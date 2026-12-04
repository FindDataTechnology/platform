# Proposal

## Why

待办（owner inbox）同一屏上「等你」出现**三个互不相等的数**，且侧边栏与页签读的是「同一份信封」——这正是 `Sidebar.tsx` 注释声称「deliberately the SAME number」的那个承诺，实际已经破了。

2026-12-04 真机取证（ego-browser，aloadtree 身份，`/inbox` 单帧快照）：

| 位置 | 显示 | 来源 |
|---|---|---|
| 左侧栏「待办」角标 | **58** | `Sidebar.tsx:665` — `/api/inbox?lanes=<5 lanes>` 的 `counts.waiting` |
| 页签「等你 · N」 | **62** | `InboxPage` 走 `fetchInbox()` **不传 lanes** → 全 9 车道 `counts.waiting` |
| 面板「等我」大数 | **100** | `InboxPage.tsx:191` `nowWaiting = counts.waiting + fleetsNow.open` |

三处根因：

1. **车道范围不一致**：侧边栏显式把扇出限制到 5 条车道（`input-request,skill-candidate,persona-candidate,guidance-patch,fleet-decision`），而 `InboxPage` 的 `fetchInbox()` 不传 `lanes`，服务端 `buildInbox` 于是读**全部 9 条**车道（`owner-inbox.js:686-689`）。多出的 `fleet-iteration / team-approval / flow-acceptance / notification` 各自贡献 waiting 项 → 62 > 58。
2. **面板重复计数**：`nowWaiting = counts.waiting + (fleetsNow?.open ?? 0)`，而 `fleetsNow.open` 是 `/api/fleets` 各舰队 `openDecisions` 之和（`InboxPage.tsx:165`，`fleets.js:2046` 的 `openDecisionRows.length`，**全部 route，含 deputy**）——其中 owner 路由的那部分**已经在 `counts.waiting` 里**。实测 `fleetsOpenSum=38`，而 `fleet-decision` 车道的 waiting 恰好=38，`counts.waiting`=58。`InboxPage` 注释写「falls back to inbox-only」，题意应是**去重后相加**，实现却直接相加 → 58+38≈96，再加随时间 60s 轮询的两处读数错位，实测看到 100。
3. **`{time}` 未插值**：面板底部 `t("inbox.now.asOf", { time: nowAsOf })`，但 locale 文案是 `"截至 {time}"`（单花括号），i18n 引擎按 `{{time}}` 插值 → 原样渲染 `截至 {time}`（中英都是）。`InboxPage.tsx:286` 的 `data-testid="inbox-now-asof"` 可复现。

用户在这一屏无法知道「到底有多少件等我」，也就无法信任批量审批 / 侧栏红点。这是核心工作流（主人处置队列）的判据面，必须诚实且一致。

## What Changes

- **一处真源**：`fetchInbox()` 与侧边栏角标使用**同一个车道集合**。选「全 9 车道」为零改真源：把侧边栏的显式 5 车道清单改为调用同一常量（导出自 `packages/core` 或 `server/owner-inbox.js`），使两处从构造上不可能再分叉。`InboxPage` 继续读全部车道（它要展示所有类别）。
- **去重求和**：面板「等我」改为 `counts.waiting`（已含 owner 路由的舰队拍板），不再叠加 `fleetsNow.open`。若仍想展示「舰队侧还有多少」，用**另一个**明确标注的块（如「其中舰队拍板 N」），且从 `counts` 里按 lane 拆出，不另取 `/api/fleets`。
- **asOf 插值**：locale 改为 `{{time}}`（中/英/其余语种一并），或调用处改传单花括号（择一并全语种统一；优先改 locale 使其与其余键的 `{{}}` 约定一致）。

## Impact

- 能力：`owner-inbox`、`web-chat-ui` 的待办角标、inbox 面板聚合。
- 文件：`web/src/components/Sidebar.tsx`（角标车道清单）、`web/src/pages/InboxPage.tsx`（`nowWaiting` 与 asOf）、`packages/core/src/inbox.ts`（导出车道常量）、`web/src/locales/*/common.json`（`inbox.now.asOf`）。
- 真源：`server/owner-inbox.js` 不动（`counts.waiting` 本身正确；它的 `LANE_IDS` 已冻结，作为唯一清单）。
- 风险：低——纯读面数字，不改任何写路径或车道语义。要回归「侧栏角标与页签数字在任意车队状态下相等」「面板等我 = 页签等你」「asOf 显示真实时间，不再出现字面 `{time}`」。
- 负例自证：构造一个只有额外车道（如 `team-approval`）有待办、且某舰队有 deputy 路由 openDecision 的场景，断言三处数字仍相等。
