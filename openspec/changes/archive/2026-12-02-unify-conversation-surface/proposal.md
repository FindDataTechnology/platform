# Proposal

## Why

721「AI 对话」已经是三条产品线的核心交互，但同一种交互被实现成了多套互不相认的东西：

- **四套流式传输**：壹座 WebSocket（`packages/core/ws/client.ts`）、智语房间共享状态机、智语访客手写 `EventSource`（绕过共享状态机、且没有 Markdown）、团队 A2A 手解 SSE、萬星自己的 `chat-core.js` 手解 SSE。
- **多套气泡与壳**：壹座 `/chat`、`CopilotDock` iframe、智语房间、智语访客、萬星站内 `ChatView`、萬星嵌入 `EmbedView`、萬星跨线副驾（被壹座 iframe 引入）。同一句「我的消息」在壹座是 `primary-deep`，在智语是 `primary`；萬星站内是印章红，嵌入件默认藏青；暗色在萬星嵌入件是 URL 参数。
- **同一 agent 两个样子**：萬星的站内对话与嵌入件在问询渲染、超时、登录、额度、own-key 触发上各有实现，问询结果一个渲染成灰气泡、一个渲染成左边条。
- **没有可共用的呈现层**：对话 React 组件住在 `web/src/components`，不是包，只有壹座自己能 alias；萬星物理上够不到，只能另造。

用户走查的直接感受是「样式也好、交互也好都很奇怪」。这不是单页美化能修的：只要契约和呈现层不统一，下一个面就会重新长出一套。

**为什么是现在**：对话构建/试用（工作室 AI 起草、舰队/智语副驾、市場试用、萬星部署与对话）正在成为主入口；再往这些面上叠功能，是在四套引擎、五种构建语法、四种试用语法上继续分叉。先收口，后续每个面才有一处可改。

## What Changes

**P0 契约层（headless）**

- 从 `packages/core` 抽出并补全 `conversation-contract`：统一的 turn / block / delta / tool / ask / input_request / proposal / action / artifact / error 模型；两个投影 `ApplyWsEvent`（壹座现有 WS）与 `ApplyA2aFrame`（萬星 `message/stream`，补齐 tool/proposal 映射）；统一 `HostContext` 信封与「宿主页面提供的上下文（非用户指令）」前缀；统一 `ConversationController`（发送/停止/加载/重试），**不依赖 zustand 单例**，宿主自行注入传输。
- 传输差异只允许存在于 adapter：除 adapter 外禁止手解 SSE/`getReader()`/`EventSource`。

**P1 呈现层（chat-kit）**

- 把壹座现有 `Chat / AssistantTurn / UserTurn / ToolBlock / ThinkingBlock / SkillBlock / ActivityGroup / Markdown / ActionCard / QuestionCard / InputRequestCard / Composer / ChatWelcome / ChatHeader` 搬进 `web/src/components/chat-kit/`（只搬家、抽槽、不改行为）。
- 一个 `MessageBubble`：主对话、智语房间、智语访客、萬星共用；用户气泡 token 收敛为一个。
- 一个 `Markdown` 渲染器：壹座（Shiki + ECharts）为准，萬星 `wx-md` 与智语访客的纯文本退役，保留白名单与 XSS 策略。
- 一个 `AskCard` / `ProposalCard` / `ActionCard`；`InputRequestCard` 与 `InputRequestInboxCard` 的字段渲染合一。
- 三种挂载壳复用同一 Kit：**Page**（壹座 `/chat`）、**Dock**（面内副驾）、**Embed**（访客/站外）。壳只差侧栏、上下文条、身份/额度条，不差气泡与流式。

**P2 迁移与对齐**

- 壹座 `/chat` + `CopilotDock`：迁到 ChatKit，行为零变化（e2e 先行）。
- 智语访客改用共享 `ZhiyuRoomClient` + 共享消息渲染，补 Markdown。
- 团队 A2A 的答案渲染改走对话层（不再裸 `<p>`）。
- 萬星 `ChatView` / `EmbedView` 迁移到同一 Kit：承认访客身份/额度/matters 为宿主槽；统一强调色注入、暗色机制、问询渲染、客户端超时；补 tool/thinking/proposal 渲染。萬星为独立仓，以 npm 包接入（另立 fd-wanxing 侧 change 承接）。

**设计规则**

- **一套对话语法 + 各站强调色**：结构、间距、字号、圆角、流式指示、工具/问询/提案卡完全统一；强调色由站点注入（壹座灯泡蓝、萬星印章红）。
- 暗色只认 `color-scheme` / `prefers-color-scheme`（或宿主显式传入），删除嵌入件 `?mode=dark`。
- 删除嵌入件藏青默认 `#0f172a`，统一走 `--chat-accent`。
- 一个流式指示：助手「思考中」活动行 + 发送键原地变停止。

**非目标**

- 不改身份与额度链（萬星匿名令牌/自有 key、壹座 forward_auth、谦面匿名）。
- 不把智语房间改成 turn 对话：事件时间线保留，只共享气泡、composer 与传输状态机。
- 不在本 change 提升「构建/试用」语法（那是 `conversational-build-and-trial` 的范围）。
- 不抹掉各产品的宿主功能（萬星 allowance/matters/导出、壹座大纲/计划面板）。

## Capabilities

### New Capabilities

- `conversation-contract`: 传输无关的对话模型（turn/block/proposal/action/artifact）、WS 与 A2A 两个投影、HostContext 信封、ConversationController 接口与 adapter 边界。
- `conversation-kit`: 家族共享的对话呈现层与三种挂载壳（Page/Dock/Embed），包含必须共用的消息气泡、流式指示、工具/问询/提案卡、Markdown 渲染、主题注入与跨仓漂移门。

### Modified Capabilities

- `web-chat-ui`: 壹座主对话、副驾 dock 与嵌入件的呈现必须来自 `conversation-kit`；用户气泡 token 唯一；流式指示唯一；萬星跨线副驾与原生对话面共用同一对话语法。
- `web-design-system`: 对话面纳入唯一原语层（chat-kit）；禁止第二个 Markdown 实现与手写气泡；新增对话语义 token（`--chat-accent` 等）并纳入对比度/设计闸。
- `copilot-workbench`: 副驾 dock 明确为三种挂载壳之一，形状与行为由 `conversation-kit` 提供，三轴（壳/上下文/工具）语义不变。
- `zhiyu-widget`: 智语访客嵌入必须复用共享房间状态机与共享消息渲染（含 Markdown），不得另行手写流订阅。

## Impact

- **代码**：`packages/core/src/`（新增 conversation 模型与 adapter；保持无 DOM、传输注入）；`web/src/components/chat-kit/`（新目录，迁入现有组件）；`web/src/pages/ChatPage.tsx`、`web/src/components/CopilotDock.tsx`、`web/src/pages/ZhiyuRoomPage.tsx`、`web/src/pages/ZhiyuEmbedPage.tsx`、`web/src/components/fleet/TeamCallDialog.tsx`、`web/src/components/Markdown.tsx`；`facet/web` 通过既有 `@` alias 零拷贝复用。萬星侧：`fd-wanxing/wanxing-web/src/{chat-core.js,views/ChatView.jsx,views/EmbedView.jsx}` 接入版本化 Kit（另立 change）。
- **规格**：新增 `conversation-contract`、`conversation-kit`；为 `web-chat-ui`、`web-design-system`、`copilot-workbench`、`zhiyu-widget` 提供 delta。
- **依赖/发布**：`@platform/core` 仍为源码包；契约层发布为公开 npm 包 `@finddatatechnology/fd-conversation-kit`（MIT），各宿主以普通依赖 + 版本锁引入；呈现层先仓内单源，跨仓后续同样走发布包。
- **验收**：壹座主对话与 dock 的 e2e 行为零变化；同一条真实 A2A 流在 adapter 下产出与壹座等价的 turn（含工具与失败负例）；同一 agent 在萬星站内/嵌入件/壹座三处渲染同一 turn 的 DOM 契约一致（除强调色）；传输门、渲染门、设计门、i18n 门、跨仓漂移门全绿。
- **风险面**：`useChatStore` 单例——Kit 只吃 `ConversationController`；谦面未声明 `zustand`；跨仓源码包比 monorepo 脆，故先契约与 Kit、后萬星接入，并每面保留旧壳到 parity 全绿。
