# Tasks: conversation-multi-agent-ux

## 1. 共享契约与服务端

- [ ] 1.1 共享契约与纯函数：`packages/core/src/types/ws.ts` 增 `MentionRef`/`MentionCandidate`/`TurnSpeaker`/`TurnUsageDetail` 与 `prompt.mentions` 字段；`packages/core/src/lib/chat-ux.ts` 提供 `mentionTriggerAt`/`filterMentionCandidates`/`dedupeMentions`/`aggregateConversationUsage`/`estimateCost`；`test/chat-ux-lib.test.mjs` 覆盖分桶与未上报口径（验证：`node --test test/chat-ux-lib.test.mjs`）
- [ ] 1.2 服务端 @ 候选与解析：`server/chat-mentions.js`（候选=preset 名录 + fleet persona 成员按标题；`resolveMentionTargets` 去重、未知角色点名报错）+ `server/routes/chat-mentions.js`（`GET /api/chat/mention-candidates`，在 `server.js` 注册）+ `server/chat-mentions.test.mjs`（验证：`node --test server/chat-mentions.test.mjs`）
- [x] 1.3 回合署名与 usage 细项累积：`server/dsh-events.js` 按 step 累加 `T.usageDetail`（缺失细分记 null）、挂 `subagentUsageByParent` 的 `subagentTokens`、回合带 `speaker`（preset/member + model + harness）与 `mentionTarget`，`done` 载荷 additive 输出 `speaker`/`usageDetail`；`server/dsh-events-usage.test.mjs`（验证：`node --test server/dsh-events-usage.test.mjs`）
- [ ] 1.4 usage 与署名持久化：`db.js` 幂等迁移给 `chat_messages` 加 `meta TEXT`；`chat-history.js` 的 `recordMessage` 接收并写入 meta；`server/routes/chat-history.js` 历史读取把 meta 映射回回合（usage/usageDetail/speaker）；`server/chat-usage-persist.test.mjs`（验证：`node --test server/chat-usage-persist.test.mjs`）
- [ ] 1.5 @ 发送与 fan-out 调度：`server/chat-fanout.js` 调度器（每角色独立 `roleTurnId`/独立会话槽/上下文隔离/失败隔离/单独 `cancel_role_turn`，无执行器 fail loud）+ `server/ws.js` 的 `prompt` 分支处理 `mentions`（缺省走原路径、未知角色报错、单角色直答、多角色 fan-out、带 `roleTurnId` 事件）+ `server/chat-fanout.test.mjs`（验证：`node --test server/chat-fanout.test.mjs`）
- [x] 1.6 chat-store 多角色回合模型：`packages/core/src/store/chat-store.ts` 处理 `role_turn_start`/带 `roleTurnId` 的增量与 `done`/`error`、本地扩展 `ChatTurn` 带 `speaker`/`usageDetail`/`roleTurnId`、`done` 落 `usageDetail`、按角色卡 `cancel_role_turn` + `test/chat-store-role-turns.test.mjs`（验证：`node --test test/chat-store-role-turns.test.mjs`）

## 2. 对话呈现层（单一真源 `web/src/components/chat-kit`）与 facet

- [ ] 2.1 `RoleMentionPicker.tsx` + `Composer.tsx` @ 触发（词首 `@`、排除 `a@b`、与 `/` 互斥）、原子 chip、发送带 `mentions`；`web/src/components/chat-kit/role-mention.test.mjs`（验证：`node --test web/src/components/chat-kit/role-mention.test.mjs`）
- [ ] 2.2 署名与多角色卡 + 对话详情：`AssistantTurn.tsx` 署名行/时间/状态/usage 脚注、`TurnAttribution.tsx`、`Chat.tsx` 同轮多角色分组、`ConversationUsageDetails.tsx`（总计=Σ各轮、按角色/模型/harness 分布、未上报桶、带价目版本戳的估算）、`web/src/pages/ChatPage.tsx` 入口；`web/src/components/chat-kit/chat-ux.test.mjs`（验证：`node --test web/src/components/chat-kit/chat-ux.test.mjs`）
- [ ] 2.3 单一真源闸 + facet 消费修复：`scripts/check-chat-kit-single-source.mjs`、`test/chat-kit-single-source.test.mjs`、`web/src/components/chat-kit/index.ts` 转出口 `ForkableTurn`/`VersionToggle`、`facet/web/src/ConversationTranscript.tsx` 只从 `@/components/chat-kit` 引入、`facet/web/src/conversation-model.ts` 不再丢弃 `usage`（并映射进 `conversation-client.ts`）、更新 `facet/web/src/conversation-model.test.mjs`（验证：`node scripts/check-chat-kit-single-source.mjs && node --test test/chat-kit-single-source.test.mjs facet/web/src/conversation-model.test.mjs`）
- [ ] 2.4 facet 对话入口：`facet/web/src/ChatEntryView.tsx` 经 `@` alias 挂载 `@/pages/ChatPage`、`facet/web/src/App.tsx` 加 `#/chat` 路由与入口、失败态与壹座同口径；`facet/web/src/chat-entry.test.mjs`（验证：`node --test facet/web/src/chat-entry.test.mjs`）

## 3. 评审与验收

- [ ] 3.1 评审：核对 5 条 delta spec 与 design 的 D1–D7 全落地（验证：`npx openspec validate conversation-multi-agent-ux --strict`）
- [ ] 3.2 验收：单一真源闸 + 全部新增单测全绿（见 tasks.yaml 3.2 命令）