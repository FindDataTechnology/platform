# Design

## Context

See proposal.md — Why。现状：`facet/web/src/ConversationTranscript.tsx` 已用 chat-kit 的 `UserTurn`/`AssistantTurn`，但注释表明"controller-driven、不驱动活会话，且内部依赖壹座 store"。pack 详情页用 `onOpenChat → window.open(platform/chat)` 跳走。

## Goals / Non-Goals

- **Goal**：谦面页内开窗跑对话，替掉跳转；同形于壹座/萬星外窗。
- **Goal**：会话来源接 C3 托管端点（默认）/ C2 本地网关；BYOK 透传。
- **Non-Goal**：不新画窗口（复用 conversation-window ChatKit）；不自建执行。

## Decisions

### D1：挂发布版 ChatKit，不升级成第二套窗口

直接用 `conversation-window` 的 ChatKit 组件 + 注入 WindowSession，`ConversationTranscript` 里那个"store 依赖"的 shortcut 顺势消解（不再读壹座 store）。

### D2：会话来源经一个 client 打到 C3/C2

新会话 client 按配置选托管端点或本地网关；turn 的流式 delta 喂给 ChatKit。执行在服务端，前端只渲染。

### D3：匿名友好

谦面是匿名优先市场页；窗口按 WindowSession 注入匿名档位（额度/试用），额度不可得如实显示，不复用登录态伪造。

## Risks / Trade-offs

- [ChatKit store 依赖] → 本 change 把 ConversationTranscript 从"读壹座 store"改为"接会话 client"，消掉 shortcut。
- [匿名与登录态混合] → 复用 conversation-window 既有匿名档位语义，不自造。
- [端点不可达体验] → 诚实降级（见 spec），不留空面板。

## Migration Plan

1. 加会话 client（C3/C2）。
2. pack 详情页 `onOpenChat` 改为页内窗口（挂 ChatKit + client）。
3. 分享页 `/t/<slug>` 同步接入。
4. 回滚：保留次级"去壹座"链接；窗口是 UI 层叠加，移除即回到跳转。

## Open Questions

- 匿名访客的额度来源——托管端点给匿名档位，还是本地网关（无额度概念）？按部署形态定，spec 不锁死。
