---
stories: [us-chat-multi-agent-harness-turns, us-chat-role-mentions, us-chat-composer-turn-details, us-chat-token-usage-breakdown, us-chat-shared-surface-facet-yizuo]
---

## Stories

- us-chat-multi-agent-harness-turns
- us-chat-role-mentions
- us-chat-composer-turn-details
- us-chat-token-usage-breakdown
- us-chat-shared-surface-facet-yizuo

# Proposal: conversation-multi-agent-ux — facet 与壹座对话交互升级（@ 角色 · 多 agent/harness 署名 · token 消耗与分布）

## Why

用户 2026-12-19 提出：优化 facet 和壹座的对话交互体验——参考 Marvis / Orca 做好多个 agent 与 AI harness 的对话展示；输入框支持 @ 一个或多个特定角色直接回答；优化对话框与对话细节；参考 opencode 对话详情页展示 token 消耗与分布，让用户知道 token 花在哪，方便智能体团队的迭代和管理；facet 目前没有完整对话能力，考虑与壹座共用一套交互方案。

现状（2026-12-19 核对）：壹座 `/chat` 是单 active agent/preset 的文本对话——`AssistantTurn` 只有实时回合的 `in/out` token 脚注（历史回载即丢）、`ControlStrip` 有上下文水位；没有 @ 提及、没有多角色同轮回答、对话面没有 harness 维度。facet 只有 pack 详情/团队页的 `ConversationWindow`（`facet chat` CLI 支持 dsh/ACP harness，但 web 无完整对话入口），`conversation-model.ts:472` 把 `usage` 事件直接丢弃。两份 chat-kit 并存（`packages/chat-kit/src` 20 文件 + `web/src/components/chat-kit` 30 文件，facet 同时从两边 import）。蓝图：`product-blueprints/ai-chat-facility.yaml` v3（用户 2026-12-19 拍板定稿，本 change 挂 5 条新故事）。

## What Changes

- **回合署名（多 agent / 多 harness 展示）**：assistant 回合随服务端元数据携带 speaker（角色 kind/id/name + model + harness）；回合头部显示「角色 · 模型 · harness」，值来自服务端随回合下发的元数据，未上报显示缺失占位、不伪造；同轮多角色渲染为各自独立的署名回答卡（各自工具轨迹/状态/usage），工具轨迹只出现在调用者卡内。
- **@ 角色**：Composer 输入 `@` 弹角色选择器（↑↓ / Enter / Esc / 字符过滤，与 `/` 命令选择器互斥，`a@b` 不误触发）；候选 = 当前 cell 已装 pack 声明的对话 preset + 用户自建 preset + 当前所属智能体团队中 persona-backed 成员（按团队标题寻址）；非 persona 成员（cluster/tool/a2a）不可选；选中角色为原子 chip（退格删一个）；发送载荷带结构化 `mentions: [{kind, id, title}]`；手输未知/已删角色 → 提示并拒绝发送。
- **单角色直答**：@ 1 个角色 → 该角色作为回答者回复（回合署名 = 该角色）；不 @ 时行为与现状逐一致（单 active agent，服务端不额外起角色）。
- **多角色并行 fan-out**：@ N≥2 个角色 → 服务端对每个角色各起一个独立回合并行执行（独立署名卡 / 各自 usage 与状态 / 任一角色可单独停止 / 单角色失败只标该卡 error）；重复 @ 同角色去重只答一次；角色间上下文隔离（甲看不到同轮乙的回答）；回合记录带 `mention_target`。
- **token 消耗与分布**：usage 随回合持久化（input / output / cacheRead / cacheWrite / reasoning + 子代理用量；运行时未报留空 ≠ 0），历史回载仍显示逐轮 token 脚注（显示「未上报」而非 0）；新增「对话详情」页/侧栏：会话总计 = 各轮之和（fixture 可验算），按角色 / 模型 / harness 的 token 分布（占比 + 数值，可下钻到轮次，未上报不进占比分母）；有价目时显示成本估算 + 价目版本戳 +「估算非账单」，无价目显示未定价；fan-out 各角色独立归账（脚注与分布一致）。
- **共用一套对话交互（单一真源）**：facet 与壹座的对话面组件（转录 / 对话框 / @ 选择器 / fan-out 卡 / usage 详情）全部来自 `web/src/components/chat-kit` 同一源（经既有 `@` alias 消费），facet 不再直引 `@finddatatechnology/chat-kit` 的副本组件；facet 补完整对话入口（新会话 / 历史会话 / 与壹座同口径失败态）；同一快照在两宿主渲染结构、可访问名、署名 badge、usage 脚注逐字段一致；新增静态闸 `scripts/check-chat-kit-single-source.mjs`。
- **不做**：不改 dsh「会话固定 preset、已有回合的 session 不重组」契约（fan-out 走独立角色会话 / 会话级 persona 停车，不重组既有会话）；不重做对话后端与 BYOK 链路；不做计费 / 账单 / 发票（成本只是带价目版本戳的估算）；不做 IM 桥 / 语音视频 / 工单；tide 七岗位（planner/proposer/implementer/reviewer/verifier/steward/dispatcher）不进 @ 候选；不改 `@finddatatechnology/fd-conversation-kit` npm 包（跨仓发版不在一期，`@platform/core` 以本地扩展类型承载 speaker/usage 细项）。

## Capabilities

### New Capabilities
- `conversation-role-mentions`: @ 单/多角色直接回答——候选来源与解析（对话 preset + 团队 persona 成员，按标题寻址，未知角色拒发，去重）、结构化 mentions 载荷、单角色直答、多角色并行 fan-out（独立回合/失败隔离/可单独停止）、角色间上下文隔离与 mention_target 记账。
- `chat-turn-attribution`: 回合署名与多角色并列回答卡——每回合头部「角色 · 模型 · harness」来自服务端元数据、同轮多角色各自独立署名卡、工具轨迹按角色归属、未上报诚实占位。
- `chat-token-usage-detail`: token 用量持久化与对话详情页——回合级 usage 细项随历史持久化、会话汇总 = 各轮之和、按角色/模型/harness 分布可下钻、成本估算带价目版本戳（非账单）、fan-out 独立归账、未上报诚实空缺。

### Modified Capabilities
- `conversation-kit`: 新增 @ 角色选择器/原子 chip 与回合细节（署名/时间/状态/usage 脚注）组件；明确共享 kit 为 facet 与壹座对话面的单一真源与「同快照同构渲染」判据。
- `chat-usage-display`: 用量从「仅实时回合脚注（历史回载即丢）」扩为「随回合持久化、回载仍显示逐轮脚注并可展开细项」。

## Impact

- 共享层（paas-tide）：`packages/core/src/types/ws.ts`（`MentionRef` / `MentionCandidate` / `TurnSpeaker` / `TurnUsageDetail`、prompt 的 `mentions` 字段）、`packages/core/src/store/chat-store.ts`（mentions 发送、fan-out 多角色回合状态、usage 细项落 turn）；新增纯函数模块（mention token 解析与候选过滤、usage 聚合与成本估算、回合归属投影）。
- 服务端：`server/ws.js`（prompt 的 mentions 分支与 fan-out 调度）、新增 `server/chat-mentions.js` 与路由 `GET /api/chat/mention-candidates`、`server/dsh-events.js`（usage 细项累积 + speaker / mention_target 元数据）、`chat-history.js` + `db.js`（`chat_messages` 迁移列 meta 存 speaker/usage/mentionTarget，读写兼容旧行）。
- 前端：`web/src/components/chat-kit/`（Composer @ 选择器与原子 chip、AssistantTurn 署名与 usage、Chat 多角色卡、新增 ConversationUsageDetails 面板）、`web/src/pages/ChatPage.tsx` 接线；`facet/web/src/ConversationTranscript.tsx`、`facet/web/src/lib/conversation-client.ts`、`facet/web/src/conversation-model.ts`（停止直引 package 副本组件、usage 不再丢弃、facet 对话入口补齐）。
- 脚本/闸门：新增 `scripts/check-chat-kit-single-source.mjs`（单一真源静态闸）。
- 数据：`chat_messages` 增列（meta JSON：speaker/usage/mentionTarget）；旧行缺省不回填、显示诚实空缺。
- 兼容：不 @ 时与现状逐字节一致；`done.usage` 旧字段保留；新字段 additive。不涉及 fd-conversation-kit 发版。
- 数据源：`product-blueprints/ai-chat-facility.yaml` v3（9 故事；本 change 挂 5 条新故事：S1–S5）。