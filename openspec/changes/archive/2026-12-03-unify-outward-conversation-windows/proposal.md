# Proposal

## Why

内窗已统一，但客户/访客看到的窗口仍是四套以上实现：萬星 `ChatView`/`EmbedView` 自有 `chat-core` 与 `wx-md`；四条产品线各带一份逐字节相同的 `SiteCopilot.tsx`（zhengxin 还有私版）；智语访客手写 EventSource；law-bench 是 CopilotKit 默认浮窗；ERP AG-UI 无统一窗口。同一回答在不同窗口排版不同、工具轨迹丢失、主题机制不同。

## What Changes

- 发布 React `@finddatatechnology/chat-kit`（内窗 ChatKit + ConversationController，宿主注入主题/身份/额度/导航），与已发布的 contract 包同源。
- 补 AG-UI adapter（law-bench/ERP）与 SSE/房间 adapter（智语）；所有窗口只认同一 turn/block。
- 萬星外窗重写：`EmbedView`/`ChatView` 用 ChatKit；loader 协议与绑定表不变；四条线删除 `SiteCopilot` 副本，改发布包一行挂载。
- 智语访客接共享房间状态机与消息渲染；law-bench 域助手用 ChatKit 连接既有 `/copilotkit`（保留 runtime，换 UI）。
- 一个 `WindowSession` 信封：placement / identityKind / quotaSource / trialEligible / theme；匿名/租客/登录/自有用量共用额度条与升级呈现。
- 一个主题机制：语义 token 注入，各线保留强调色；暗色只由 `color-scheme` 决定。
- 一个试用窗口：`Try(target, context, firstPrompt)` 在所有对外入口落到同一窗口。

**非目标**：IM 通道（归 `unify-channel-conversations`）；不改绑定表与 loader 宿主协议；不做每线独立窗口。

## Capabilities

### New Capabilities
- `conversation-window`: 对外窗口的唯一定义——placement、WindowSession 身份/额度信封、主题注入、共享渲染与流式、loader/宿主边界。

### Modified Capabilities
- `line-reception-copilot`: 宿主改用发布包一行挂载，绑定表/loader 不变。
- `web-chat-ui`: 内窗与外窗共用同一 ChatKit 与 adapter；手写 SSE/第二套 markdown 退役。

## Impact

- 新 React 包（从 `web/src/components/chat-kit` 抽出）；`fd-wanxing/wanxing-web`；四条线站点；`ZhiyuEmbedPage`；`law-bench-internal/assistant-ui`；`fd-erp-vertical-api/agui.py` 客户端。
- 验收：同一 agent 同回合在萬星站内/嵌入件/线路官网/智语访客/law-bench DOM 契约一致（除强调色与宿主栏）；loader 协议不变；主题双态对比度通过。
- 风险：跨仓发布与版本漂移；访客身份/额度各家不同，统一只到窗口层。
