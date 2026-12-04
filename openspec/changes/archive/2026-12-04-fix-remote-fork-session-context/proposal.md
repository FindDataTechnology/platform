# Proposal

## Why

远端 OpenAI 兼容 agent 的 fork 取的是「当前会话」历史，不是本轮目标会话——切会话后上下文错配（单用户答非所问，共享运行时跨会话串味）：

- `server/agent-session.js:756-758` 的 `remoteForkMessages()` 固定读 `chatHistory.currentSessionId()`（全局 live 指针）。
- `streamRemoteChat` 已正确在 `:783` 捕获目标 `sessionId = explicitSessionId || currentSessionId()`，但 `:801` `remoteForkMessages()` **没把 sessionId 传进去**。
- `server/ws.js` 在 `await skills.expandDocRefs(...)` 之后才调 `streamRemoteChat(entry, ..., sid)`；await 期间 `switchToSession` 会改 `ctx.dshSessionId`。默认并发调度下切会话不会中止旧轮，窗口真实存在。
- 结果：prompt 被受理后、fork 真正发出前用户切到另一会话 → 远端 agent 收到**另一个会话的完整转录**，回答却写回原会话。

`concurrent-chat-sessions` D6 的既有契约本就是「目标 sessionId 在任何 await 之前解析，回复归提问会话」。同类 `:1140` 也有 `getChatMessages(currentSessionId())` 的读法，一并核。

## What Changes

- `remoteForkMessages(sessionId)` 接收目标 id；`:801` 调用点传 `sessionId`。
- 复核 `:1140` 等同型读点，凡「按本轮会话」的读都必须用已解析的目标 id，不用全局指针。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现 `concurrent-chat-sessions` D6 的会话归属契约，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/agent-session.js`。
- 影响人群：多连接/慢 doc 展开时切会话的用户；共享运行时的跨会话隔离。

**Non-goals**：不改 A2A 通道（它用 context_id=sessionId，不受影响）；不改调度模型。
