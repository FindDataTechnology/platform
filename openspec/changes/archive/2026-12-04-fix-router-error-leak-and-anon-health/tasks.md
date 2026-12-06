# Tasks

## 1. 错误信息泄漏

- [x] 1.1 `gateway/proxy.js`：`respondCellDown` JSON 分支对客户端只回 `{ error: "Cell unavailable" }`，不再拼接 `err.message`。
- [x] 1.2 具体错误经 `redactAddress`（IPv4:port、`[IPv6]:port` → `<host:port>`）后写 `console.error`。
- [x] 1.3 导航请求的 503 HTML 恢复壳保持不变。

## 2. 匿名面 shard 0 健康

- [x] 2.1 `gateway/router.js` 导出 `isConnectFailure`，作为「执行体不可达」的唯一判定口径。
- [x] 2.2 `gateway/router-entry.js` 匿名转发 shard 0 时传 `onError`：仅连接类错误 `router.health.markDown(0)`。

## 3. 验证

- [x] 3.1 红：`respondCellDown` 响应体实测含 `Cell unavailable: connect ECONNREFUSED 127.0.0.1:41234`；匿名转发失败后 shard 0 未标记（第二次请求仍 200/被转发）。
- [x] 3.2 绿：`node --test scripts/test-proxy-cell-down.mjs scripts/test-cell-router-entry.mjs scripts/test-cell-router.mjs` 29/29 通过。
- [x] 3.3 `node --test scripts/test-proxy-upgrade-guard.mjs` 1/1 通过。
- [x] 3.4 `openspec validate fix-router-error-leak-and-anon-health --strict` 通过。
