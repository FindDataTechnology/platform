# Proposal

## Why

谦面网页没有自己的对话面：pack 详情页的"聊天"按钮 `window.open` 跳到 `platform.finddatatech.cloud/chat`，把人推出谦面。代码里早垫好了 `facet/web/src/ConversationTranscript.tsx`（注释写明 "Facet has no conversation surface of its own"），只差一个真会话来源。

C1/C2/C3 之后，会话来源有了（本地内核运行层 / 托管端点）。本 change 让**谦面网页成为第三类宿主**：在 pack 详情/分享页内嵌对话窗，用 `conversation-window` 同一套 ChatKit 渲染，打 C3 托管端点（或 C2 本地网关）起会话，替掉跳壹座。

## What Changes

- **谦面站点接入外窗**：pack 详情页与 `/t/<slug>` 分享页挂 `conversation-window` 的同一 ChatKit，注入 `WindowSession`（identity/额度/theme），不再 `window.open` 跳走。
- **会话来源接 C3/C4 端点**：窗口的 turn 打到 C3 托管会话端点（默认）或 C2 本地网关（若配置本地）；BYOK 透传语义与 C3 一致。
- **替换跳转**：pack 详情页现有的 `onOpenChat → platform.../chat` 改为在页内开窗；保留一个"去壹座做更多"的次级链接，但对话本身留在谦面。
- **诚实降级**：端点不可达 / 未登录 / 无 provider 时，窗口如实显示不可用与下一步（配 provider / 登录），不渲染假对话、不留空面板。

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `conversation-window`: 补「谦面站点作为对外窗口宿主之一接入同一 ChatKit，会话来源接托管/本地会话端点」的行为；现有四条（同一 ChatKit、WindowSession 注入、一个主题、loader 不变）不变。

## Impact

- **代码**：`facet/web/src/App.tsx`（pack 详情去 `window.open`，改内嵌窗口）、`facet/web/src/ConversationTranscript.tsx`（升级为可驱动会话的窗口挂载点，或直接用 `conversation-window` 的 ChatKit 组件）、新增会话来源 client（打 C3/C2）。
- **依赖**：`conversation-window` 的发布版 ChatKit（已存在）、C3 托管端点 / C2 本地网关。
- **数据**：窗口会话（短生命周期）；无新持久表。
- **风险**：谦面是匿名优先的市场页，窗口要处理匿名访客（额度/试用按 WindowSession 注入）——复用既有 conversation-window 的匿名档位语义，不自造。
- **验收**：谦面 pack 详情页内嵌对话窗，与某 agent 跑通一轮；端口径与壹座/萬星同形（仅强调色与宿主栏不同）。
