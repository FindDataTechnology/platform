# Proposal

## Why

聊天 WS 两处回合生命周期缺陷会让会话损坏：

1. **就绪等待超时分支直接 `return`，不关回合。** `server/ws.js:747-752`：`const ready = await waitForRuntimeReady(ctx); if (!ready) { ctx.sendToViewers(sid, {type:"error", message:"Agent is still initializing"}); return; }`——此时 `dispatchTurn` 已同步置 `isStreaming=true`，而这个 `return` 既不 throw（走不到外层 `catch` 的 `ctx.finishTurn`，`ws.js:794-806`），也不调用 `finishTurn`。结果：无 `done`；`isBusyFor(sid)` 恒真 → 该会话之后每条 prompt 都被拒「Agent is still responding」；`stop_turn` 也依赖 idle；只有子进程真崩溃（`bridge.exit`）才自愈。一次超预算（>~120s）的重启/卡死就把会话变死号，刷新重连也恢复不了（`resync` 仍报 `running:true`）。
2. **重连 resync 的快照先取后发、中间夹 `await`。** `ws.js:1294` 先 `ws.viewedSession = result.id`，`:1300-1305` 取 `turnEvents` 快照，`:1306` `await windowTranscript(result)`，`:1308` 才发 `session_loaded`。窗口内到达的直播 delta 先发给本连接（客户端 append），随后 `session_loaded` 用「持久化 transcript + 旧快照」整体替换 `turns`（`chat-store.ts:1374-1420`），窗口内 delta 两处都没有 → 文本缺块；若回合恰在此窗口结束，`done` 先被消费、`session_loaded` 却带 `running:true`+旧快照 → 客户端重新 `isStreaming=true` 且再无 `done`（卡死）。

## What Changes

- **就绪超时收尾**：该分支改为 `throw new Error("Agent is still initializing")`（让既有 catch 调 `finishTurn`），或就地 `ctx.finishTurn(undefined, sid)` 再 `return`。保证任何失败路径都重置 streaming、发 `done`。
- **resync 原子性**：先 `await windowTranscript` 再取 `turnEvents` 且发送路径中间不 await；或在过渡期用每连接 seq 缓冲直播事件、快照后按 seq 续发；`done` 在 `session_loaded` 之后补发。
- 两条都为「失败/重连不把会话置死」服务。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复既有 turn 生命周期/重连语义，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/ws.js`（dispatch run 的 ready 分支、resync 快照）、可能 `packages/core/src/store/chat-store.ts`（seq 去重）。
- 影响人群：所有 web 聊天用户（长重启后死会话、断线重连文本缺块/卡 streaming）。

**Non-goals**：不改 turn 超时预算值；不改 prompt 协议。
