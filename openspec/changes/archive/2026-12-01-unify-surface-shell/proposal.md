# Proposal

## Why

「每个页面都丑、都不一样」不是一个页面没调，而是**旗舰面拒用了共享骨架**。`web-design-system` 早已供给 `PageShell` + `StatesKit` + `RouteSkeleton`（标题/副标题/主动作/过滤条/三态齐备），17/33 个面在用；但**16 个绕开它的面恰好是停留最久的那几个**：`/chat`、`/fleets`(2572 行)、`/agents/studio`(1294)、`/zhiyu/:room`(1332)、`/models`、`/dashboard`、`/custom-presets`、`/trace`。它们各自铺页头，连「标题多大」都在四档之间乱跳（实测：`text-base`×3、`text-lg`×6、`text-xl`×2、`text-2xl`×6、`2xl→3xl`×1），而 `PageShell` 的刻度是 `text-xl`。

后果：同样一次「进一个面、读标题、找主动作」的动作，在不同面有不同节奏；三态（载/空/错）在旗舰面经常缺位或各写一份。用户走查原话「每个页面都很丑」正是这套 sys­temic 不一致，而不是某一页的像素问题。

**为什么是现在**：`split-zhiyu-room-monolith` 正在拆一个房间页、`unify-*` 正在收对话引擎/呈现层——它们各自解决了引擎与单页，但没人解决「所有面共享同一个壳」。再逐页 polish 会把 33 次动作变成 33 个新分叉；现在把壳收口，后续每个面自然长在壳上。

## What Changes

- **把既有 `PageShell` 收成唯一壳层 API**，不重造：
  - 定死一档标题刻度、一档分区标题、一档 micro-label（收编现有四档散乱）；
  - 增一个 **full-bleed 变体**（窄头：返回·标题·副标题/状态·主动作 + 不建滚动的整块内容槽），供将来画布型面共享 chrome。
- **把确实违反骨架的列表/表单面搬上壳**：`models`、`dashboard`、`trace`（实测这些面自带 `text-2xl` + `p-6`/`mx-auto` 手搓头，与 17 个已上壳的面不一致）。
- 三态一致：这些取数面在 pending/空/错 时走 `StatesKit`，不再空白或裸「无数据」。
- **范围修正（阅读代码后的证据，见 design D7）**：`chat`（对话画布，故意无页头，导航开关+状态条即 chrome）、`agents/studio`（自带 back+可编辑名字的编辑器标题栏）、`zhiyu/:room`（monogram+标题+状态+单菜单的紧凑头）、`fleets`（标题+切换+动作的连贯头）**并非"绕过骨架"**——它们已有各自一致的自定义画布 chrome，强行套壳会回归；`custom-presets` 是嵌在材料市场里的**面板**（`h2`），非页。故本变更**不**改造它们，只提供 full-bleed 变体供将来需要时用。
- **不**动导航族、**不**动路由、**不**碰在途 `unify-*` / `split-zhiyu-room-monolith`（正交）。

## Capabilities

### New Capabilities

（无——本变更收编既有 `web-design-system` 的能力，不新增能力。）

### Modified Capabilities

- `web-design-system`: 新增「每个工作面 SHALL 经共享壳层渲染」「全站标题刻度唯一」「full-bleed 变体供画布型面共享 chrome」「每个取数面三态齐备」四项要求；不删除既有 token/原语/键盘/棘轮门要求。

## Impact

- 代码：`web/src/components/ui/page-shell.tsx`（收刻度 + 增 full-bleed 变体）；`web/src/pages/{ModelsPage,DashboardPage,TracePage}.tsx` 改用壳；`states-kit` 补齐三态。
- 规格：`web-design-system` 追加要求；不改 `app-navigation` / `layout-configuration` / `sidebar-nav-families`。
- 不变：导航族结构、路由、后端接口、权限、任何对话引擎或数据契约（与 `unify-conversation-surface` 正交）。
