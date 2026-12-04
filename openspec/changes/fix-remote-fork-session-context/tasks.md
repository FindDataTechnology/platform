# Tasks

## 1. fork 用目标会话

- [ ] 1.1 `server/agent-session.js`：`remoteForkMessages(sessionId)` 接收目标 id，内部 `ctx.db.getChatMessages(sessionId)`；`:801` 调用点传已解析的 `sessionId`。验证：受理后切会话，远端收到的是原会话历史。
- [ ] 1.2 复核 `:1140` 等同型 `getChatMessages(currentSessionId())` 读点，改用本轮目标 id。
- [ ] 1.3 加一条回归：构造「受理后切会话」窗口，断言 fork 历史 = 目标会话。

## 2. 验收

- [ ] 2.1 单测红绿对照：先写「fork 读当前会话而非目标」的失败用例，再修到绿。
- [ ] 2.2 真机/沙箱：两会话并发，快速切换后远端 agent 上下文仍属本轮会话；附证据。
