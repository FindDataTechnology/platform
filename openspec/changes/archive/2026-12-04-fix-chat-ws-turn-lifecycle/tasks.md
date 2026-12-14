# Tasks

## 1. 就绪超时收尾

- [x] 1.1 `!ready` 分支改为调用新增的 `failTurn(ctx, sid, message)`：发 error 后 `ctx.finishTurn("error", sid)`（重置 streaming、发 `done`、清 turn state、`onRuntimeIdle`），再 return。验证：`server/ws-turn-lifecycle.test.js` 断言 error 与 finishTurn 都发生（负例：只发送不收尾则测试挂）。
- [x] 1.2 复核其它早退：`answer_question` / `switch_session` 的「still initializing」return 都在 dispatch 之前（`setStreaming` 未置位），不会 wedge；prompt 的第二次 `waitForRuntimeReady` 未就绪时 `session.prompt` 抛错，已由外层 `catch` 的 `finishTurn` 收尾。仅 `!ready` 一处是 dispatch 后早退，已修。

## 2. resync 原子性

- [x] 2.1 两处（resync 快路径与非 resync 切换路径）都把 `await windowTranscript(result)` 提到 `running`/`turnEvents` 快照之前，快照到 `send` 之间无 await（单线程原子）。快照晚于 transcript 读取 ⇒ 窗口内结束的回合报 `running:false`、窗口内的事件进 `turnEvents`，不会出现「先 done 再 running:true 无 done」的卡死。无需每连接 seq 缓冲（本改动用「反转取样顺序」达到同一原子性，更小）。
- [x] 2.2 回合在窗口内结束：因 2.1 的取样顺序，`session_loaded` 的 `running` 反映 await 之后的真实状态；结束时为 false，客户端不会重新进入 streaming。若结束时 `done` 先到，其后 `session_loaded` 带 `running:false`，收敛。

## 3. 验收

- [x] 3.1 前提可达性：`waitForRuntimeReady` 仅当 `dshBridge.isReady() === false` 持续整个预算（默认 120s）才返回 false——常规重启（`SPAWN_BUDGET_MS` 45s）不会触发；触发条件是 >120s 的卡死/重启循环。**频率低但真实**，且一旦触发会话永久 wedge（只能等 bridge.exit），故值得修。`windowTranscript` 是异步 SQLite 窗口读，await 窗口真实存在。
- [~] 3.2 红绿对照完成（旧代码下 `failTurn` 未导出 → 测试链接失败；修复后绿）。**真机**（长重启后会话恢复、断线重连文本完整）需出片部署后补；本次限本地定向单测。
