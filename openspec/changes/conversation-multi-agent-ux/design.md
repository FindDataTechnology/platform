# Design: conversation-multi-agent-ux

## Context

- 蓝图：`product-blueprints/ai-chat-facility.yaml` v3 的 5 条新故事（S1–S5）。需求动机见 `proposal.md` Why，行为契约见 `specs/`。
- 现状（2026-12-19 核对）：
  - 壹座 `/chat`：`web/src/components/chat-kit/*`（30 文件，绑 `@platform/core` store）+ `packages/chat-kit/src/*`（20 文件，host-agnostic 发布包，v0.1.3）。facet 的 `ConversationTranscript.tsx` 同时从两边 import（`AssistantTurn/UserTurn/ComposerShell` 来自 `@/components/chat-kit`，`ForkableTurn/VersionToggle` 来自 `@finddatatechnology/chat-kit`）。
  - 服务端：`server/ws.js` 的 `prompt` 单路径 → `ctx.session.prompt(text, sid)`；回合态在 `ctx.turnStateBySession`（`server/dsh-events.js`），`T.usage = {inputTokens, outputTokens}` 取最后一步（上下文大小）；`done` 载荷带 `usage`；`chat_messages` 只有 `content/blocks`，usage 不落库（历史回载丢）；`server/dsh-events.js` 对子代理用量已有 `recordSubagentUsage` / `subagentUsageByParent`。
  - 会话 ↔ preset：共享 dsh child 全局一个 `ctx.currentPreset`；`switchPresetTo` 会重启 child；dsh bridge 支持按会话 parking（`bridge.setPreset({sessionId, presetId})`，见 `ctx.parkChatPersona`）。
  - `Turn` 类型来自 npm 包 `@finddatatechnology/fd-conversation-kit`（0.1.1，独立仓库 `~/finddata/fd-conversation-kit`，本期不改）。
  - 成本：`server/model-price-table.js` 已有价目归一化与版本戳的先例（`agent-turn-metering`）。
- 约束：不改 dsh「会话固定 preset、已有回合不重组」契约；不 @ 时行为逐一致；新字段 additive；不新增第三套 chat-kit。

## Goals / Non-Goals

**Goals:**
- 一套对话交互真源（`web/src/components/chat-kit`）同时服务壹座与 facet，同快照同构渲染。
- 回合署名（speaker）、@ 单/多角色（fan-out）、usage 细项持久化与对话详情页可测可批。
- 所有新增行为都有 `node --test` 可判的纯函数/契约测试 + 一条单一真源静态闸。

**Non-Goals:**
- 不改 `@finddatatechnology/fd-conversation-kit` npm 包（`@platform/core` 本地扩展类型承载 speaker/usageDetail/mentions）。
- 不动 dsh 固定 preset 契约（不重组已有回合的会话）；不做计费/账单（只做带价目版本戳的估算）。
- 不做新的会话后端；facet 的对话入口复用同一 socket/会话后端与同一套 chat surface。
- 不给 tide 七岗位做 @ 通道；不做 IM 桥、语音视频、工单。

## Decisions

### D1 单一真源 = `web/src/components/chat-kit`（第一方唯一对话呈现层）

- 现状是"两份 chat-kit 并存 + facet 双源 import"。本期不把 store-bound 组件（`Composer` 32K、`ControlStrip` 34K、`Chat` 20K）抽成 npm 包（需先解耦 `@platform/core` store 与发版流程），而是明确：**`web/src/components/chat-kit` 是 facet 与壹座对话面的唯一真源**，facet 经既有 vite alias `@ → web/src` 消费。
- facet 里仅剩的 `@finddatatechnology/chat-kit` 直引（`ForkableTurn/VersionToggle`）改为由 `web/src/components/chat-kit/index.ts` 转出口（`export … from "@finddatatechnology/chat-kit"`），facet 只 import `@/components/chat-kit`。`packages/chat-kit` 继续作为对外嵌入 SDK，不再被第一方对话面直接引用。
- 新增静态闸 `scripts/check-chat-kit-single-source.mjs`：① `facet/web/src` 出现 `from "@finddatatechnology/chat-kit"` → 红；② `facet/web/src` 出现同名对话组件副本文件（`AssistantTurn.tsx` / `Composer.tsx` / `ToolBlock.tsx` / `RoleMentionPicker.tsx` / `ConversationUsageDetails.tsx`）→ 红；③ `web/src/components/chat-kit/index.ts` 必须导出约定组件集（含新增的 `RoleMentionPicker`、`ConversationUsageDetails`）。
- 备选：收敛到 `packages/chat-kit` 发 npm —— 解耦 + 发版成本高，拒；新建第三套 —— 蓝图 non_goals 明确禁止。

### D2 回合署名（speaker）随服务端元数据下发，不靠客户端猜

- wire 字段（additive）：
  ```ts
  interface TurnSpeaker { kind: "preset" | "member" | "agent"; id: string; name: string; model?: string | null; harness?: string | null }
  ```
  - `name`：preset 取 roster 的 `name`（`ctx.getAgentPresets()`），团队成员取 `member.title`；查不到退回 id（不编造）。
  - `model`：回合实际运行模型 id（`ctx.runtimeModel?.id ?? ctx.session?.model?.id`）。
  - `harness`：壹座内建运行时记 `"dsh"`；facet hosted 会话取会话的 `harness`（`entry.harness`）。
- 两条路径都带：实时 `done` 载荷（`speaker`）与历史读取（`chat_messages.meta.speaker`）；旧数据（无 `meta`）客户端显示占位/省略，不伪造。
- 备选：客户端用当前 `currentPreset` 猜 —— 切 preset 后历史会张冠李戴，拒。

### D3 usage 细项累积 + 持久化 + 对话详情

- **两种口径并存**：`T.usage = {inputTokens, outputTokens}` 保持现状（最后一步 = 实时上下文大小，`context meter` 与旧客户端靠它）；新增 `T.usageDetail` 按 step 累加（消费口径）：
  ```ts
  interface TurnUsageDetail {
    inputTokens: number; outputTokens: number;
    cacheReadTokens: number | null; cacheWriteTokens: number | null; reasoningTokens: number | null;
    subagentTokens: number | null;  // 该回合子代理用量（subagentUsageByParent 汇总）
    steps: number;
  }
  ```
  运行时没报的细分字段记 `null`（≠ 0）。`done` 载荷 additive 带 `usageDetail`。
- **持久化**：`db.js` 迁移给 `chat_messages` 加 `meta TEXT`（JSON：`{speaker?, usage?, mentionTarget?}`，与 `blocks` 列同样式 `ALTER TABLE`）；`chat-history.recordMessage` 接受 meta 并写入（旁路失败不阻断回合）；`getChatMessages` / 历史读取 API 把 meta 映射回回合对象（`usage` / `usageDetail` / `speaker` / `mentionTarget`）。
- **聚合纯函数**（`packages/core/src/lib/chat-ux.ts`，`node --test` 可直接测）：`aggregateConversationUsage(turns)` → `{ total, turns, reported, unreported, byRole[], byModel[], byHarness[] }`；分母只算已上报 usage 之和，未上报单列桶；`estimateCost(...)` 按传入价目表四分量估算并带 `priceVersion`，无价目返回 `{ priced: false }`（UI 显示「未定价」，不是 0）。
- **UI**：`web/src/components/chat-kit/ConversationUsageDetails.tsx`（对话详情页/侧栏）——会话总计 = Σ 各轮（fixture 验算）、三维度分布可下钻、成本估算带版本戳与「估算非账单」；入口在 `ChatPage` 头部（按钮/抽屉）。
- 备选：只在 `done` 里给（现状）—— 刷新即丢，无法做团队管理，拒；把用量存进 trace store —— trace 是有保留期的观测，不是会话记录，拒。

### D4 @ 提及：触发、候选取数、结构化载荷

- **触发**：`Composer` 里仅当光标前是词首 `@`（前一个字符为行首/空白）才开 `RoleMentionPicker`；`a@b`、`/` 后、词中 `@` 不触发；`/` 斜杠命令选择器优先（同一时刻只开一个）。纯函数 `mentionTriggerAt(text, caret)` 放 `packages/core/src/lib/chat-ux.ts` 以便测试。
- **候选**：新路由 `GET /api/chat/mention-candidates`（`server/routes/chat-mentions.js`，复用现有鉴权中间件）→ `{ candidates: MentionCandidate[] }`：
  - `{ kind: "preset", id: presetId, title: presetName }`：已装 pack 声明的 preset + 用户自建 preset（roster 同源，隐藏规则沿用 `presetsMessage`）；
  - `{ kind: "member", id: memberId, title: member.title, presetId: member.targetId }`：`listFleets()` 未归档且 `isPersonaBackedTargetKind(member.targetKind)` 的成员（按团队标题寻址；重名时带上团队名）。
  - 非 persona 成员（cluster/tool/a2a）不出现在候选。
- **载荷**：`prompt` 消息新增 `mentions: MentionRef[]`（`{kind, id, title}`）；正文仍保留用户输入的文本，服务端以 `mentions` 为准（不解析裸文本）；选中角色在输入框是原子 chip（draft 级别数组，退格删一个）。
- **解析（服务端纯函数 `server/chat-mentions.js`）**：`resolveMentionTargets({ mentions, candidates })` → 去重（按 `kind:id`）后的 targets；任一条在候选名录里不存在 → `{ ok:false, code:"unknown_mention", mention }`，ws 回 `error`（点名角色）且不产生任何回合。

### D5 单角色直答与多角色 fan-out 调度

- **不 @ 或缺省**：`data.mentions` 缺省 → 走现状单 active agent 路径（同一段代码零改动路径）。
- **@ 1 个角色**：把该回合路由到该角色的对话配置（预设/团队成员对应的 preset）：复用 dsh bridge 的按会话 parking（`bridge.setPreset({sessionId, presetId})`）让该会话按角色 preset 作答；回合的 `speaker` 取该角色。若团队成员的 `presetId` 缺失或 preset 不可用 → 拒发并点名（不退化到默认 agent 冒名顶替）。
- **@ N≥2 个角色（fan-out）**：`server/chat-fanout.js` 的调度器（纯逻辑可测 + 可注入执行器）为每个角色产出一个**独立角色回合**：
  - 独立 `roleTurnId`（如 `<userTurnId>:<kind>:<id>`），事件（delta / tool / done / error）都带 `roleTurnId` 与 `speaker`；
  - 每角色一个独立会话槽（独立的 dsh session id / 会话级 parking），`prompt` 输入只含用户原问题 + 共享会话历史前缀，**不含同轮其他角色回答**（上下文隔离）；
  - 失败隔离：单个角色 `runRoleTurn` reject → 仅该卡 `error`，其他角色继续；
  - 去重：`resolveMentionTargets` 已按 `kind:id` 去重；
  - 可单独停止：`{ type: "cancel_role_turn", roleTurnId }` → 仅取消对应角色执行并标 interrupted；
  - 无执行器（旧部署/测试 fake ctx）时 fail loud（错误提示「多角色并发不可用」），不静默退化单角色。
- 备选：串行 switchPresetTo 逐角色（会重启共享 child、打断当前会话、把历史串进同一 preset）—— 拒；让主 agent 汇总（用户拍板要并行 fan-out）—— 拒。

### D6 客户端回合模型（chat-store）与多角色卡

- `packages/core/src/types/ws.ts` 加 `MentionRef` / `MentionCandidate` / `TurnSpeaker` / `TurnUsageDetail`，`Turn` 的本地扩展类型 `ChatTurn = Turn & { speaker?: TurnSpeaker; usage?: TurnUsage; mentionTarget?: string; roleTurnId?: string }`（`chat-store` 导出，不改 npm 包）。
- `chat-store` 新消息分支（additive）：`role_turn_start`（追加一张 assistant 回合，带 `roleTurnId`、`speaker`）→ 现有 `delta`/`tool_*` 带 `roleTurnId` 时路由到对应回合（不改现有无 `roleTurnId` 的路径）；`done` 带 `roleTurnId` 收尾该回合；`error` 带 `roleTurnId` 标该卡 error。`stopStreaming` 对 fan-out 发 `cancel_role_turn` 针对当前卡。
- 渲染：`Chat.tsx` 按"用户轮 → 随后若干角色 assistant 回合"分组渲染；`AssistantTurn` 头部加 `TurnAttribution`（角色·模型·harness）、时间、状态；同轮多角色各一张卡（不合并）；`ConversationUsageDetails` 由 `aggregateConversationUsage(turns)` 驱动。

### D7 facet 对话入口

- facet/web 加 `#/chat` 视图（`ChatEntryView.tsx`）经 `@` alias 挂载 `@/pages/ChatPage`（与壹座同一组件，同一 socket 会话后端）；未登录/无 provider 复用壹座同口径失败态。
- `facet/web/src/ConversationTranscript.tsx` 改为只从 `@/components/chat-kit` import（`ForkableTurn`/`VersionToggle` 走 index 转出口）。
- `facet/web/src/conversation-model.ts`：`usage` 事件不再 `break` 丢弃，映射进回合 `usageDetail`/`usage`（hosted 会话 `done.usage` 字段已有）。
- 备选：给 facet 单独写一个简化聊天页 —— 违反单一真源，拒。

## Risks / Trade-offs

- [fan-out 在共享 dsh child 上的并发/隔离能力未知] → 调度器做成可注入执行器（纯逻辑先测通：去重/隔离/失败隔离/单独停止），真实执行走按会话 parking 的独立 session 槽；若运行时并发受限，按角色顺序驱动但仍各自独立回合/独立卡（事件带 `roleTurnId` 不会串），并在日志点名。
- [给 `chat_messages` 加列影响既有库/既有查询] → 与 `blocks` 列同款幂等 `ALTER TABLE`（PRAGMA 检查后再加），旧行 meta 为 NULL 走「未上报/省略」分支；读写两端的旧形状都有单测。
- [改 `Composer`（32K）引入回归] → @ 选择器作为独立组件 `RoleMentionPicker.tsx` + 纯函数触发判定；只在 `mentionTriggerAt` 命中时挂载；不命中时 Composer 行为与现状逐一致（既有测试与源码断言双保险）。
- [两份 chat-kit 的既有 import 可能漏改] → `scripts/check-chat-kit-single-source.mjs` 进任务卡验收命令，实现后任何回退即红。
- [usage 细项字段名在 dsh/ACP 不同 transport 不一致] → 归一化函数只认 `inputTokens/outputTokens/cacheReadTokens/cacheWriteTokens/reasoningTokens` 及其 camel/snake 别名；缺省 null，不猜 0。

## Migration Plan

- 只做 additive schema（`chat_messages.meta` 列）与 additive wire 字段；旧客户端/旧数据忽略未知字段即可工作。
- 回滚：新字段无人读即退化为现状（usage 脚注只在实时回合出现、无 @ 菜单入口隐藏）。
- 发布：无新外部依赖、无新服务；`node scripts/check-chat-kit-single-source.mjs` 与新增单测纳入验证卡。

## Open Questions

（无——影响规格/方案/拆卡的问题已在拍板节点解决：域=ai-chat-facility、@ 候选=preset+团队成员、多 @=并行 fan-out、边界=四项）