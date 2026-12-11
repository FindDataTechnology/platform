# Proposal

## Why

两个宿主的对话面今天都是「看历史 + 在当前流里说话」：壹座有 `/chat/:sessionId` 只读回放；facet 的 `ConversationTranscript` 是 live 快照、零历史。**「编辑式回放」——挑历史里任意一轮，改了再从那轮重跑/分叉——两边都没有**。用户想「这个问题的上下文保留，换一个措辞再问一次」时，只能新开会话、上文全丢。

基座其实都在：
- `conversation-contract` 已定义统一 turn/block 模型与 adapter 边界（传输无关）
- dsh-bridge 有 session resume（`resume` 语义存在，续跑同会话可行）
- `agent-fork-lineage` 已定义了 agent manifest 的 fork/lineage 纪律——**对话 fork 可以复用同一套 lineage 词汇**（fork 自哪个会话的哪一轮）
- chat-kit 组件（UserTurn/AssistantTurn/Composer）已是两宿主单源

缺的是把「轮」变成可编辑对象：`session → turn → fork(fromTurn) → 编辑 → 重跑`。

## What Changes

- **turn 级 fork**：会话内任意一轮可 fork 出新会话——原会话不动，新会话以「该轮之前的历史」为前缀；fork 关系落 lineage（复用 `agent-fork-lineage` 的 vocabulary：`forkedFrom: {sessionId, turnId}`）。
- **编辑式重放**：fork 后，该轮的 user 输入进入编辑器预填（Composer 变体），修改后重跑；后续助手轮由模型重新生成（旧轮作为可对照的「原版本」并排展示，可切换）。
- **kernel API**：facet kernel session 层增 `forkSession(sessionId, fromTurnId)`；**dsh 适配器不支持历史注入（spike 实测），返回结构化不支持错误**；hosted facet 暴露 `POST /api/session/:id/fork`（仅 kernel session 路径）。
- **两宿主共用组件扩展**：chat-kit 增 `ForkableTurn` 包装（hover 出现「从此处重来」）+ `DiffTurnToggle`（原版本/新版本切换）——纯展示，不绑定路由/状态，符合 `web-design-primitives`。
- **规格入口**：新能力 `conversation-fork-replay`；lineage 声明挂靠 `agent-fork-lineage` 的既有五条纪律（fork 不 confer official、lineage 必须显示、写入落用户域）。

## Capabilities

### New Capabilities

- `conversation-fork-replay`: 对话轮的 fork 与编辑式重放——turn 级分叉、历史前缀继承、原/新版对照、lineage 落账。

### Modified Capabilities

（无——`conversation-contract` 的 turn/block 模型与 adapter 边界不动；本能力在其上新增 fork 语义。`agent-fork-lineage` 不动，仅复用其词汇。）

## Impact

- 代码：`packages/facet-kernel/src/session.js`（`forkSession` 契约）、`packages/facet-kernel/src/dsh.js`（**标记不支持历史注入**）、`packages/chat-kit/src/`（`ForkableTurn`、`DiffTurnToggle`）、`facet/session-routes.js`（`POST /api/session/:id/fork`）、`facet/web/src/ConversationTranscript.tsx`（同组件）。
- 数据：lineage 字段落会话存储（facet kernel session 内存句柄 + hosted `~/.facet` 会话文件；壹座 `chat-history` 标记 BLOCKED）。
- 测试：kernel fork 契约单测；chat-kit 组件的 RTL 测试；facet hosted e2e 一条（fork→编辑→重跑→对照）。
- 风险：dsh 的 resume 语义是「继续同会话」，fork 需要「新会话 + 前缀」——**spike 实测 dsh 不支持历史注入**，故本 change 范围收窄至 **facet kernel session（hosted chat）**，壹座路径显式标记 **BLOCKED: 依赖 dsh 历史注入能力**。
- 与 11.x 关系：chat-kit 的组件扩展会先于 11.6/11.7 落，避免迁移后再返工补 fork 入口。
