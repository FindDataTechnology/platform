# Proposal

## Why

官网右下角同时挂着三个聊天入口（Chatwoot 客服挂件、萬星 Copilot、智语演示房间），但它们互不知道对方存在：**Copilot 没有转人工的出口，Chatwoot 没有 AI**。访客在 Copilot 里问了复杂问题只能被 AI 硬答或放弃；访客点开 Chatwoot 浮标则落到一个 `outgoing_url` 指向 `127.0.0.1:9/noop` 的 agent bot，也就是永远没人接的黑洞。

更紧迫的是：**现有的转人工守卫方向是反的，一接就哑。**

`server/routes/bot-events.js` 在 `conversationStatus === "pending"` 时让 AI 闭嘴。但读 Chatwoot 4.19.0 源码与真实数据后确认，`pending` 在 bot 收件箱里的意思是「AI 正在接待」，不是「等人接」：

- `conversation.rb:316` `determine_conversation_status` → `set_active_bot_conversation` 把**每个** bot 收件箱会话的新生状态写成 `pending`（源码自带 `TODO: make this an inbox config`），并挂 `ai_assignee = AgentBot`。
- `conversation.rb:184` `bot_handoff!` 的准入是 `return false unless pending?` —— `pending` 是**交接的起点**，不是终点。
- `features.yml` 里 `pending` 的 UI 文案是 "Waiting for contact information"。
- 真实库印证：conversation 9 = `status=2(pending)` + `ai_assignee_type=AgentBot`。

用 fd-bot 真实的 `parseCallback` 重放 Chatwoot 真会发的首条消息 payload，结果是 `handed-off (status pending)` —— **AI 从第一条消息起就静音**。这条链此前从未真跑过（`outgoing_url` 是 `noop`），所以缺陷一直没暴露。

同时 `lib/escalate.js` 也在往反方向走：它发 `{status:"pending"}` 作为「升人工」的动作，而 pending 是 AI 队列。用 agent bot token 设 pending，访客仍在 AI 手里，人看不到。

## What Changes

- **BREAKING**（行为语义）：AI 静音的唯一判据改为 `assignee_type === "User"`。删除 `conversationStatus === "pending"` 这条判据——它把「AI 接待中」误读为「人已接手」。
- 转人工从「设 pending」改为「指派真人」（`POST /conversations/:id/assignments`），使会话真正进入人工队列。
- 新增 agent 侧转人工出口：agent 在回合内判断自己答不了时调用同一份 `escalateToHuman`，而不是只留一个运维端点。
- 对外入口（Copilot 与 Chatwoot）共用一份匿名访客标识，使同一个访客在两边是同一个 contact 与同一段会话。
- 转人工时把 Copilot 侧已有的对话上下文带入 Chatwoot 会话，使接手的人不必让访客重述。

## Capabilities

### New Capabilities

- `outward-bot-handoff`: 机器人在对外入口上「什么时候该闭嘴、什么时候该把人交给人类」的语义。包含：会话归属的判据（人 vs AI）、静音规则、升级动作、升级后的状态、以及 AI 主动升级的出口。这条能力是平台无关的——Chatwoot 只是当前唯一的实现面。
- `outward-visitor-identity`: 同一个访客跨多个对外入口的身份统一。包含：匿名标识的铸造与持有、两端写入同一标识、同一标识解析为同一 contact 与同一会话、以及无标识时的降级行为。

### Modified Capabilities

无。`bot-relay` 管的是机器调用方投递，`zhiyu-im-bridge` 管的是 IM 群与房间互转，都不覆盖「对外 AI 转人工」。现有 `bot-events.js` 的守卫从未被任何 spec 覆盖，因此不是修改既有规格，而是首次把它写成规格。

## Impact

- `server/routes/bot-events.js` — 删除 pending 判据，保留并明确 `assignee.type === "User"` 判据（该判据经核验是正确的：适配器取 `meta.assignee_type` 的大写字面量 `'User'`，不是 `meta.assignee.type` 的小写 `'user'`）。
- `lib/escalate.js` + `server/routes/bots.js` — 升级动作从 toggle_status 改为 assignments；既有 `/api/bots/:id/escalate` 端点语义随之改变。
- `fd-bot/src/adapters/chatwoot.js` — 无需改动（`assignee` / `conversationStatus` 已经原样透传，缺省为 `null` 而不伪造）。
- `fd-bot/src/envelope.js` — 无需改动。
- 新增：agent 侧转人工工具。
- 新增：Copilot 匿名标识与 Chatwoot `contacts.identifier` 的双写（`identifier` 有 `UNIQUE(identifier, account_id)` 约束，现成可用）。
- 新增：转人工时经 Chatwoot `additional_attributes`（jsonb）携带上下文。
- 配置：Chatwoot 侧 agent bot 的 `outgoing_url` 指向 fd-bot 回调面，并建一条 chatwoot binding。
- 不影响：`zhiyu-widget`（智语房间嵌入）与 `zhiyu-im-bridge` 的既有行为。
