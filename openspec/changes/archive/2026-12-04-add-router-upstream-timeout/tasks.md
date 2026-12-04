# Tasks

## 1. 上游截止时间

- [x] 1.1 `gateway/proxy.js`：`upstreamTimeoutMs()` 读 `SHARD_UPSTREAM_TIMEOUT_MS`（默认 30000，`0` 关闭，非法值回落默认）。
- [x] 1.2 `proxyHttp`：建连到响应头之间计时；超时先 `target.onError(ETIMEDOUT)`，再回 `503 + Retry-After: 30` + `{"error":"upstream_timeout"}`，并中止上游。
- [x] 1.3 `proxyUpgrade`：计时到上游首个字节（握手应答）；超时向客户端写 `503 + Retry-After: 30` 并 `onError`。
- [x] 1.4 已开始应答的响应/握手后长连接清除计时器，不被切断。

## 2. 客户端断开不误判

- [x] 2.1 HTTP：`res` close（且未正常结束）置 `clientGone`、中止上游；错误处理器在 `clientGone` 时不调用 `onError`。
- [x] 2.2 WS：客户端 socket error/close 置 `clientGone`；上游错误在 `clientGone` 时不上报。

## 3. 测试

- [x] 3.1 红→绿：静默上游（接连接永不响应）→ 第一次 `503 + Retry-After + upstream_timeout`，第二次在 router 层 `503 shard_unavailable`，上游只被拨号一次。
- [x] 3.2 正常响应（截止时间内）原样转发，shard 保持健康。
- [x] 3.3 客户端先断开：`router.health.isDown(0) === false`，后续请求仍被转发（不标记 down）。
- [x] 3.4 WS 静默上游：握手超时 `503 + Retry-After`，第二次 upgrade 在 router 层 503，不再拨号。
- [x] 3.5 `SHARD_UPSTREAM_TIMEOUT_MS` 解析：默认/空串/合法/`0`/非法值。
- [x] 3.6 `node --test scripts/test-cell-router.mjs` 21/21 通过；相关 `test-router-entry` / `test-cell-router-entry` / `gateway-cell-down` 23/23 通过。

## 4. 验证

- [x] 4.1 `openspec validate add-router-upstream-timeout --strict` 通过。
