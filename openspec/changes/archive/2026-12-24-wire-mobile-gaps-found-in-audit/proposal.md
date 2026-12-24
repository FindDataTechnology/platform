# Proposal: wire-mobile-gaps-found-in-audit

## Why

对着 `openspec/specs/mobile-app/spec.md` 逐条核 `app/` 源码，发现两处**spec 要求了、代码没做**的真实缺口，且它们在所有现有 CI 门里都是绿的：

- **待办徽标缺失**：spec 的 chat-turn 需求写明「The tab SHALL carry an unread badge derived from the 等你 count」，场景 `待办 badge derives from 等你` 明确断言「tab badge shows three」。但 `app/src/app/(tabs)/_layout.tsx` 只声明 5 个 `Tabs.Screen`，**没有任何 `tabBarBadge`**；`app/src/store/app-store.ts` 也没有 inbox count；`fetchInbox` 只在 inbox 屏内被调用一次。等于：徽标从未实现，而单测/typecheck/构建全绿——因为没有一条测试断言它。
- **已知面口径统一但没落到原生端**：`agent-fleet-decision-delegate` 的角标需求要求「**所有**展示该角标或等价计数的面 SHALL 采用同一口径……以及待办收件箱的徽标」；web 已实现（`Sidebar.tsx` 的 `nav-inbox-badge`，读 `/api/inbox` 的 `counts.waiting`），小程序 drawer 也有 `badge={unseenCount>0}`，唯独原生 App 的 tab 没有。

- **Tab 顺序与 purpose 文字漂移**：spec 的 Purpose 仍写「底部三 Tab（对话/定时/资源）」，而要求正文写的是「待办/对话/定时任务/资源库/智语，in that order」。代码实现的是 `index(对话)/inbox/cron/resources/zhiyu`——**首 Tab 是对话不是待办**，与要求正文「in that order」不符。这不是功能 bug（chat 首屏是既有决定），而是 spec 自相矛盾 + 代码未对齐正文顺序，属于「判据域比其名声宽/窄」的形态。

## What Changes

- **原生 App 实现待办徽标**：从 `/api/inbox` 的 `counts.waiting` 派生，经 `tabBarBadge` 显示在待办 tab；与 web 同一口径（route=owner 的 open 条目，过期不计）；刷新姿态与 web 一致（轻轮询 + 进入 inbox 时刷新）。
- **对齐 tab 顺序或改正 spec 正文**：二选一并记录——要么把待办移到首 Tab（按 spec 正文），要么把 spec 正文改成实际顺序（对话首）并把 Purpose 的「三 Tab」改为「五 Tab」。选后者（不改既有首屏决定）更小，但要在 spec 里把顺序写对。
- **补一条测试钉住徽标**：徽标派生自 `counts.waiting` 且过期项不计，红/绿可复现。

## Capabilities

### Modified Capabilities

- `mobile-app`: 待办徽标从「spec 要求」变为「代码已实现且被测试钉住」；tab 顺序与 Purpose 文字对齐到唯一一份真相。

## Impact

- `app/src/app/(tabs)/_layout.tsx`：待办 `Tabs.Screen` 加 `tabBarBadge`。
- `app/src/store/app-store.ts` 或新增 hook：轮询/派生 `counts.waiting`；`app/src/app/(tabs)/inbox.tsx` 复用同一读取。
- `app/test/`：新增主张徽标派生的测试（纯函数 + 口径）。
- `openspec/specs/mobile-app/spec.md`：Alignment 后再改正文/Purpose（经本 change 的 delta）。
