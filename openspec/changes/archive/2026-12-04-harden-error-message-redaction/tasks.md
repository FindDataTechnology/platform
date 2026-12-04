# Tasks

## 1. 共享脱敏

- [x] 1.1 新增 `lib/error-redaction.js`：`redactDetail`（URL / IPv4·IPv6 host:port / 绝对路径 → 占位符）、`publicError`（通用文案 + code，细节脱敏进日志）。
- [x] 1.2 `lib/fetch-with-timeout.js`：`FetchTimeoutError.message` 去掉 URL，URL 保留在 `err.url`。
- [x] 1.3 `server/bots/adapter.js`：`postJson` 抛错去掉请求 URL（微信/企业微信 `access_token` 在 query）。

## 2. 高危点（a）

- [x] 2.1 `server/routes/bots.js`：QR `manual(err.message)` 与发送 `502` 经脱敏 / 通用文案。
- [x] 2.2 `server/agent-session.js`：workspace 启动失败回通用文案 + `workspace_start_failed`，内部错误脱敏进日志；其余返回客户端的 dsh 错误经 `redactDetail`。
- [x] 2.3 `server/ws.js`：`error` / `cron_error` / `rename_session_error` 负载经 `redactDetail`。
- [x] 2.4 `gateway/index.js`：数据根删除失败回通用文案 + code，路径进脱敏日志。
- [x] 2.5 `server/routes/hosted-workspace.js`、`server/routes/misc.js`：建目录失败的绝对路径不再回客户端。

## 3. 中危点（b）

- [x] 3.1 `server/routes/{monitoring,clusters}.js`：12 处 500 改 `publicError`。
- [x] 3.2 `server/routes/{zhiyu-im-bridge,voice,fleets,extensions}.js` 与 `gateway/{market,packs}.js`：`502` 模板里的 `err.message` 经 `redactDetail`。

## 4. 测试与验证

- [x] 4.1 新增 `test/error-redaction.test.mjs`：helper 三形态 + `publicError` 不回原文 + timeout 不含 URL + `postJson` 不含 URL/token。
- [x] 4.2 红绿：回退 `FetchTimeoutError`/`postJson` 旧实现，两条断言变红；恢复后 4/4 绿。
- [x] 4.3 `node --test scripts/test-fetch-timeout.mjs` 10/10 绿；`scripts/test-cluster-platform.mjs` 8/8 绿；`test-cluster-ownership`、`test-monitoring-health-degraded` 绿。
- [x] 4.4 `openspec validate harden-error-message-redaction --strict` 通过。
