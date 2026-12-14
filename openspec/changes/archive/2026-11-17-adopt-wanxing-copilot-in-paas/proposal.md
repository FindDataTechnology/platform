# 壹座接入萬星跨线副驾（adopt-wanxing-copilot-in-paas）

## Why

跨线副驾的统一协议（`copilot.js` loader + 宿主钩子 + 身份/结算/问询卡/宿主意图）已经在
四条线上落地上产，并在识律做完了全链真机验收（`harden-copilot-ask-and-intent`，21/21）。
壹座是**唯一还挂着第二套副驾的一线**：`CopilotDock`（`web/src/components/CopilotDock.tsx`，
290 行）+ `lib/copilot-presets.js`（133 行）。

**但调研推翻了「删掉它、改挂 loader」这个原计划。** 两套副驾解决的不是同一个问题：

| | `CopilotDock`（壹座自有） | 萬星 widget |
|---|---|---|
| iframe 源 | 同源 `/chat?embed=copilot` | 跨站 `wanxing.finddatatech.cloud/#/embed/<slug>` |
| 连的运行时 | 平台自己的 `useChatStore`（module singleton） | 万星 runner 的 served agent（A2A） |
| 特有上下文 | **board line、focused preset、pack inspection** | 宿主经 loader 钩子递的 context/identity/intents |
| 页面动作 | 无（preset 切换是**运行时操作**，会重启 dsh 子进程） | `intent:<verb>:<arg>` 信封 |

最关键的一行是 preset：**它是 CELL 级的**（dsh 在 initialize 时烤进去，切换要重启子进程）。
那是运行时操作，不是页面动作——萬星协议按设计不支持，也不该支持。

所以「删掉 `CopilotDock`」会丢掉三样壹座特有、别的线没有的能力：看着哪条产品线的板、
哪个 pack 是这条线的助手且能切换、用户正在检查哪个 pack。

## What Changes

**① 壹座挂上萬星 loader，用它补齐跨线统一的身份与结算**

- `web/index.html` 挂 `copilot.js`（`data-line="yizuo"`，绑定已在万星侧注册为「壹座专家」）。
- 宿主钩子 `context()` 递**壹座特有**的上下文：当前路径 + 当前 board line（若在板上）+
  正在检查的 pack（若有）。
- `identify()` 递宿主自己的 Logto 票——与识律同法，访客以本人身份计费，而不是落到匿名层。

**② `CopilotDock` 保留，但职责收窄为「运行时助手」**

- 它继续负责 preset 切换（重启 dsh）与 pack inspection 的深度交互——这两件事萬星协议做不了。
- 它不再承担「这条产品线的副驾」这个角色：那个角色归萬星 widget，四条线统一。

**③ 两个入口在产品上如何并存**

- 萬星 widget（右下角浮窗）：访客/用户的**对话入口**，跨线一致的身份、额度、问询卡。
- `CopilotDock`（保留现有入口）：**工作站操作**——切换这个 cell 用哪个 pack 当助手、
  检查 pack 详情。它是「设置」不是「对话」。

如果产品认为两个浮窗同时出现会让人困惑，可以在 UI 上把一个降级成菜单项；但**不删代码**。

## Non-goals

- 不删 `CopilotDock` / `copilot-presets.js`（原计划的一部分，已撤回，理由见上）。
- 不改萬星协议去支持 preset 切换——那是运行时操作，跨站协议不该承担。
- 不改壹座现有的 chat/store 架构。
- 不动 `harden-copilot-ask-and-intent` 已归档的任何内容。

## Capabilities

### Modified Capabilities

- `web-chat-ui`（壹座 web 对话面）：新增「挂载跨线副驾 loader 并递壹座特有上下文」的要求；
  明确 `CopilotDock` 与跨线副驾的职责边界（现有「副驾 dock 注入聚焦预设并在关闭后恢复」
  那条要求保持不变——preset 切换仍归 dock）。

## Impact

- **代码**：`web/index.html`（挂 loader + 钩子）、`web/src/components/CopilotDock.tsx`
  （可能需要收窄入口文案，视产品决定）、万星侧 `line-copilots/yizuo` 绑定（ops 一次写入）。
- **风险**：两个浮窗并存可能造成视觉混淆——缓解是把 `CopilotDock` 的入口从浮窗降为菜单项，
  但这需要产品确认，代码保留。
- **验收**：壹座站点上萬星副驾浮起、匿名/登录身份正确、上下文里带 board line、
  `CopilotDock` 的 preset 切换仍然可用。
- 前置：`harden-copilot-ask-and-intent` 已归档（loader 与宿主钩子协议已稳定）。
