# Design

## Context

见 proposal「Why」。本 change 依赖 `unify-conversation-surface` 的 `conversation-contract` 与 `chat-kit`，不新建第二套对话实现。当前相关实现：

- 工作室起草：`AiDraftOverlay` + `POST /api/studio/draft`（单次、JSON、无会话），产物只落画布草稿，逐字段采用。
- 舰队/智语：空态 `copilot-dock:open` 打开副驾；写走提案/批准。
- 试用：`trialHandoff.ts` 深链、`PackDetailPage` 的 `NextStepsFooter`、`DomainDetailPage` 的 CLI 复制、`ChatPage` 的 `?domain=&prompt=&autosend=`。
- 谦面：`App.tsx` 把 `onOpenChat` 置空；`studio.js` 有 `preview` 沙箱但无前端消费者。
- 萬星部署是纯表单，AI 构建缺失（跨仓）。

## Goals / Non-Goals

**Goals:**

- 构建与试用都以「对话 + 结构化产物」出现，并复用同一 Kit。
- 起草桥、部署接口、动作闸等既有后端语义零改动。
- 每个构建/试用面都能用真实回合验收。

**Non-Goals:**

- 不做服务端多轮记忆或新会话存储（除必要的最小草稿状态）。
- 不做自动执行/自动发布。
- 不改萬星部署后端；本仓只产出跨仓任务说明。

## Decisions

### D1 构建对话复用 chat-kit，不新造面板

`AiDraftOverlay` 升级为 `BuildConversation`：一个 dialog/dock 内的 `chat-kit` 呈现 + 宿主槽（目标产物、采用面板、provenance）。采用面板保留现有逐字段 UI（抽出共享），放在对话侧或对话内消息下方。

**替代**：继续用单次侧栏，只加「继续追问」。否决：那只是把单次调用包装成聊天，没有共享回合模型，也会长成第二条渲染路径。

### D2 草稿状态在客户端，服务端起草桥保持无状态

每一轮把「当前草稿 + 用户新指令」一起发给既有 `/api/studio/draft`（或对应起草桥），服务端仍返回一份新草稿。会话状态由宿主的 `ConversationController` 持有，不新增服务端会话存储。

**替代**：服务端多轮会话。否决：要新增存储/清理/鉴权面，且与既有「无状态起草桥」契约冲突；收益只在超长上下文，当前不需要。

**代价**：每轮要带当前草稿，token 会增长；用「只发受影响字段的指令 + 摘要」控制，验收以两三轮可用为准。

### D3 试用交接是纯函数 + 一个落点

`trialHandoff` 扩成 `{target, context, firstPrompt, autosend}` 的构造器；所有入口调用它并落到 `ChatPage` 的现有深链（`preset/domain/prompt/autosend`），不新增对话页。谦面没有 `ChatPage` 时，落到谦面自己的试用对话面（复用 Kit + 只读/受限 controller）。

**替代**：每个入口各自开对话。否决：正是当前碎片化的来源。

### D4 领域页与 CLI 的关系

领域页的主动作改为「进入试用对话」；命令行复制与沙箱链接保留为次行动（对开发者仍有价值）。`DomainDetailPage` 与 `facet/DomainDetailView` 同步，避免两面再次分叉。

### D5 空态统一

所有构建面空态：主行动「让 AI 起草」（打开构建对话，带上下文），次行动「手工创建」。复用 `StatesKit.EmptyState` 的 action 槽，不新写空态组件。

### D6 萬星部署对话（跨仓）

本仓给出接入契约：部署对话产出「部署草稿」（pack、agents、模型/预算/节奏、计费模式），人确认后调既有 `POST /console/my/packs/:id/deploy`；表单保留为精细模式。实际实现另立 fd-wanxing change。

## Risks / Trade-offs

- **构建对话退化成「聊天窗 + 按钮」** → 验收必须以「同一份草稿可被多轮修改且逐字段采用」为准，不以能对话为准。
- **多轮草稿 token 增长** → 只带当前草稿与变更指令；两三轮实测后若超预算再考虑摘要或服务端会话。
- **谦面匿名试用身份/额度** → 优先如实降级（登录/去运行域），不为统一而伪造匿名能力。
- **萬星跨仓滞后** → 本 change 完成不影响萬星；但「试用入口统一」在萬星侧落地前不能宣称全家族完成，验收范围要写清。
- **起草质量** → 多轮可能放大大模型偏差；保留逐字段采用与 provenance 作为人门。

## Migration Plan

1. P3a 抽出 `BuildConversation` 外壳与采用面板，工作室先切（开关），旧 `AiDraftOverlay` 保留回退。
2. P3b 舰队/智语空态改打开构建对话；pack/部署按仓内可用性接入。
3. P4a `trialHandoff` 统一模型与 `ChatPage` 深链；市场/领域页切换主/次行动。
4. P4b 谦面试用对话面；恢复 `onOpenChat`，无运行条件时如实降级。
5. 验收：每个面真跑一轮构建与一轮试用，记录落库/provenance/真实回合证据；萬星部署对话作为跨仓跟进项。

回滚：按面开关；起草桥与部署接口未改，回滚只切呈现与入口。

## Open Questions

- 谦面试用对话是否允许匿名受限回合，或一律引导登录/去运行域？取决于匿名额度是否要开（计费决策），可先按「如实引导」实现，不改变契约。
