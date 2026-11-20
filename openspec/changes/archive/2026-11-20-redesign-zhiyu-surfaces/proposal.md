## Why

用户的原话：「用 impeccable 优化智语在壹座的交互，现在很丑。」

「丑」是感受，下面是把它拆成可验证事实的**测量**（2026-11-19，对三页源码统计）：

| 症状 | 证据 |
|---|---|
| 三页各写各的 | 只有 `ZhiyuPage` 用 `PageShell`；`ZhiyuRoomPage` 有 **12 个原生 `<button>`**（绕过 ui 组件），`ZhiyuEmbedPage` 只用 **1 个** ui 组件 |
| 圆角三档混用 | `rounded-md` 15 处 / `rounded` 4 / `rounded-2xl` 2 / `rounded-full` 1 |
| **硬编码颜色绕过 token** | `amber-50/200/600/900/950` **7 处**；`bg-amber-50` + `text-amber-900` 是**亮色专用**，暗色主题下变成刺眼白块 |
| 层次塌陷 | 房间页 **44 处 `text-xs`**，只有 11 处 `text-sm`、1 处 `text-base`——整页只有一档字号在撑 |
| 脱离标度 | 一处 `text-[10px]` |

最要紧的不是观感，是**第 3 条**：`bg-amber-50` 在暗色主题下是一块白底，而 rooms 是深夜也会看的界面。
第 1 条则是维护问题：三页各自实现同一批交互，改一次要改三遍（这一轮已经踩到——会话作用域要在
房间页加控件，而列表页与嵌入页的同类控件形状不同）。

## What Changes

把三页**收敛到既有设计系统**，而不是另造一套：

- 三页 SHALL 使用同一套页面骨架（`PageShell` 或等价）与 `ui/` 组件；MUST NOT 再用原生
  `<button>` 做页面内操作。
- 所有颜色 SHALL 来自设计令牌（`styles/globals.css` 的 `@theme`），MUST NOT 出现硬编码的
  调色板类（`bg-amber-50` 这类）；**两种主题下都必须在可读范围内**。
- 圆角与字号 SHALL 收敛到标度内的有限几档；MUST NOT 出现 `text-[10px]` 这类脱离标度的值。
- 房间页的**信息层级 SHALL 可辨**：席位消息、系统事件行、路由决定、指挥官回执、私窗、
  连接状态这六类在视觉上各有其位，MUST NOT 全部退化成同一档灰色小字。
- 三页 SHALL 共用同一份"非对话行的呈现规则"（它们已经共用 `lib/zhiyu-events.ts` 的目录；
  呈现样式也要跟上）。

非目标：
- 不改任何交互语义（发给谁、谁能看见、怎么计费）——纯呈现层。
- 不新建设计系统或组件库：`ui/` 里已有的东西够用，缺的补进去而不是就地重写。
- 不动 `ZhiyuEmbedPage` 的对外嵌入契约（它是给客户的站点嵌的，改动要更保守）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `zhiyu-room`: 「站内空间界面」——补上视觉层要求（令牌、标度、层级可辨、三页同构）；
  「智语首页的灯纪律与入口主次」——首页与房间页共用同一套骨架。

## Impact

- `web/src/pages/ZhiyuPage.tsx`（300 行）、`ZhiyuRoomPage.tsx`（1269 行）、
  `ZhiyuEmbedPage.tsx`（438 行）
- `web/src/components/zhiyu/RoomComposer.tsx`、`MeetingPanel.tsx`、`TeamAccountsCard.tsx`
- `web/src/styles/globals.css` — 若 `amber`（警示态）没有语义令牌，补一个
- 五语词条（若文案调整）
