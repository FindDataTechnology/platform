# Tasks

## 1. 就绪超时收尾

- [ ] 1.1 `server/ws.js:747-752`：`!ready` 分支改为 throw（走既有 catch 的 `finishTurn`）或就地 `ctx.finishTurn(undefined, sid)` 再 return；保证 streaming 重置、`done` 发出。验证：模拟超时未就绪后，该会话可再发 prompt（不被「still responding」永久拒）。
- [ ] 1.2 复核其它 `return` 早退路径（如 `:509` 同类「still initializing」）是否也漏收尾，一并修。验证：所有失败早退都 finishTurn。

## 2. resync 原子性

- [ ] 2.1 `server/ws.js:1294-1308`（及 `:1335-1344` 同型）：先 `await windowTranscript` 再取 `turnEvents`，或发送路径中间不 await；`viewedSession` 指向目标到 `session_loaded` 之间的直播事件用每连接 seq 缓冲、快照后按 seq 续发。验证：resync 期间到达的 delta 不丢、不重复。
- [ ] 2.2 回合在窗口内结束时：`done` 在 `session_loaded` 之后补发，客户端不卡 `isStreaming`。验证：构造该竞态，客户端最终 `done`、状态收敛。

## 3. 验收

- [ ] 3.1 先证前提可达：确认 `waitForRuntimeReady` 失败分支在真实重启/卡死下可触发（打点或构造）；resync `windowTranscript` 有可观测延迟窗口。若不可达/频率极低，报告而非硬改。
- [ ] 3.2 红绿对照 + 真机：长重启后会话可恢复；断线重连文本完整、状态收敛。附证据。
