# Proposal

## Why

`add-router-executor-health` 给 shard 加了被动/主动健康，但留下一个明确写进 design 的局限：`proxyHttp` 没有 socket 超时。一个**接受 TCP 连接但永不响应**的执行体不会触发 `upstream.on("error")`，于是：

- 用户请求无限挂住（没有上限，浏览器端只看到一直转圈）；
- 被动健康永远学不到该 shard 已死，后续同一 shard 的请求继续转发进黑洞；
- 只有部署了 `SHARD_ACTIVE_PROBE_SECS` 时，主动探测才间接覆盖这一形态；纯被动部署没有兜底。

（`add-router-executor-health` 的 design「已知局限」原话：加请求超时是另一个语义变更，留给需要它的 change。）

## What Changes

1. **上游超时可配**：`gateway/proxy.js` 的 HTTP / WebSocket 转发加截止时间，env `SHARD_UPSTREAM_TIMEOUT_MS`（毫秒，默认 `30000`，`0` 关闭，非法值回落默认）。
2. **只覆盖「尚未应答」阶段**：HTTP 截止到响应头到达；WS 截止到上游完成握手（首个字节）。已开始的响应/长连接不被切断（SSE、长轮询流不受影响）。
3. **超时 = shard down**：中止上游请求，调用 `target.onError(ETIMEDOUT)` 让 router 的被动健康标记该 shard；当前请求返回 `503 + Retry-After: 30`，body `{"error":"upstream_timeout"}`。下一次同一 shard 的请求在 router 层直接 `503`。
4. **客户端先断开不算执行体死亡**：客户端 socket 关闭/出错时静默中止上游，不调用 `target.onError`（WA 与 HTTP 同理）。

## Impact

- 能力：`cell-gateway`（shard router 的转发契约）。
- 文件：`gateway/proxy.js`（`proxyHttp` / `proxyUpgrade` + `upstreamTimeoutMs()`）、`scripts/test-cell-router.mjs`（5 条新测试）。
- 风险：低。默认 30s 远大于正常首字节延迟；只在「连接建立后无任何应答」时触发。已知不覆盖：`proxyBufferedBody`（router 不走它）、已开始但中途静默的流（需要 idle 超时，另一语义）。
