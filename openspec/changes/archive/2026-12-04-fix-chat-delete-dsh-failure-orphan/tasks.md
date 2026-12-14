# Tasks

## 1. 删除兜底

- [x] 1.1 `chat-history.js` 调 `dshBridge.deleteSession?.(id)`，检查返回值；`false` 或抛错时宿主侧 `removeTranscriptDirs([id])`。
- [x] 1.2 warn 日志包含「未确认」与删除目录数，便于运维定位没有 delete RPC 的运行时。
- [x] 1.3 复用 `server/custody-retention.js` 的 `removeTranscriptDirs`（DSH_HOME 解析同一处）。

## 2. 验收

- [x] 2.1 `scripts/test-chat-history-delete.mjs` stub 增加 `result`/`throwOn` 两种模式。
- [x] 2.2 红绿：dsh 返回 false → 索引删、转录目录删；dsh 抛错 → 同上。
- [x] 2.3 既有 happy path（返回 true）、active/not_found/并发用例保持全绿。
