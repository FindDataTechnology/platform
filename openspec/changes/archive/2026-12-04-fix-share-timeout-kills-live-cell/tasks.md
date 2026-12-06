# Tasks

## 1. 超时与拒连分开

- [x] 1.1 `readSessionFromCell` 记录 `timedOut`；超时的 error 结果返回 `status 504`，并把 `err.code` 一并带回。
- [x] 1.2 自愈条件改为 `r.status === 0 && r.code === "ECONNREFUSED"`；其余错误直接返回，不 `registry.stop`。
- [x] 1.3 读超时改读 `SHARE_CELL_READ_TIMEOUT_MS`（默认 15_000）。
- [x] 1.4 `POST /api/share` 对 `fetched.status === 504` 返回 504（Workspace timed out），其余非 200 仍 502。

## 2. 验收

- [x] 2.1 stub cell 增加 `sess-slow`（收下不答）并在 SIGTERM 时写 `SHARE_TEST_STOP_MARK`。
- [x] 2.2 `scripts/test-session-share.mjs`：慢读返回 504；等待后 marker 不存在（cell 未被 stop）；随后同一 owner 的普通读仍 200。
- [x] 2.3 红证：未修代码下慢读返回 502 且耗时 30s（15s 超时 + 被杀后重 spawn 再 15s），用例失败；修后全绿。
