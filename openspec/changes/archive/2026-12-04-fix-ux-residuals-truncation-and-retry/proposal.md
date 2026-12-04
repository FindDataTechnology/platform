# Proposal

## Why

独立复核登记了三处 UX 残留，其中两处是真缺陷、一处是待取证的口径问题。

1. **团队总览「异常 N」仍冒充全量。** `/api/fleets/overview` 已带 `total/returned/truncated`（`2026-12-04-fix-fleets-overview-truncation-and-count-form`），摘要条也追加了「仅覆盖前 M/共 N 支」。但「异常 N」这个数本身仍按**全 roster** 渲染：卡片的 `isAbnormal(o, b)` 在 `o` 缺失（第 51 支之后的舰队拿不到 overview 行）且无 board 行时**默认判非异常**。于是读者看到的是「异常 3」＋角落一行小字覆盖说明，主判据仍是确定口吻。数值域窄于名声（`judge-domain-must-not-narrow-beneath-its-name`）。
2. **侧栏收件箱角标车道从 5 变 9，数量变大。** 需先取证这是否用户可见回归，再决定恢复 5 车道子集还是保留全 9。
3. **手动重试不会重新武装配置退避。** `app-config-store` 的 `retryAttempt` 在自动重试 2s/4s/8s 用尽后停在 3；用户在 Agents 市场页点「重试」再次失败时，`scheduleConfigRetry()` 直接返回，退避链永久静默。冷启动抖动过后用户只能刷新整页。

## What Changes

1. `TeamsOverviewBoard` 的「异常 N」在 `coverage.truncated` 时改用 `abnormalPartial` 文案（5 语言），并带 `data-partial` 标记；不截断时保持原文案。新增断言：截断时数值必带 partial 文案 + 标记，且 5 份 locale 都有该 key。
2. **取证结论：保留全 9 车道，不改代码。** 依据见下「Inbox 角标取证」。变更只记录依据，避免下一轮复核再次把同一处当回归改回去。
3. `loadAppConfig` 增加 `{ resetBackoff }` 选项；仅 Agents 市场页的「重试」按钮传 `true`，把 `retryAttempt` 归零，使失败后重新走 2s→4s→8s。自动自愈的续跑（定时器内调用）不重置，否则永不耗尽。新增独立进程测试证明：耗尽后普通读不再排程，手动重试重新排 2s。

## Impact

- 文件：`web/src/components/fleet/TeamsOverviewBoard.tsx`、5 份 `web/src/locales/*/common.json`、`web/src/lib/app-config-store.ts`、`web/src/pages/AgentMarketPage.tsx`、`test/fleets-overview-coverage.test.mjs`、`scripts/test-app-config-retry-rearm.mjs`。
- 能力：`agent-teams-overview`、`extension-marketplace`（配置加载）、`owner-inbox`（仅口径记录）。
- 风险：低。异常数文案只在 truncated 时变化，机器消费仍读 `data-testid`；退避重置只挂在一个显式按钮上，自动链语义不变。

## Inbox 角标取证（决定：保留全 9）

- 变更前侧栏角标硬编码 5 车道；`2026-12-04-fix-inbox-count-and-time-consistency` 把它改为 `INBOX_LANES`（9 车道，与 `server/owner-inbox.js` 的 `LANE_IDS` 同序同集），目的是让角标与收件箱页「等你」tab 读**同一个信封**、同一个数。
- 新增的 4 条车道里，`notification` 的未读项在服务端分类为 `waiting`（`"unread" → WAITING`，已读未处理才降为 context），即「未读通知确实在等你读」；`fleet-iteration` 的失败项是 `inflight`，`team-approval`/`flow-acceptance` 同样是待人工处理项。它们不是旁路噪声。
- `InboxPage` 也用 `INBOX_LANES` 拉全量，因此回退角标到 5 会让「角标数字 ≠ 等你 tab 数字」，正是上一个 change 修掉的缺陷。全 9 是正确口径，数量变大是覆盖了此前漏算的待办，属于修复而非回归。
- 保留 `INBOX_LANES` 单一真源；不引入第二个角标专用子集。
