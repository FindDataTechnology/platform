# Design

## 截止时间放在哪

放在 `gateway/proxy.js` 的转发函数里，而不是 router 的决策层：router 只决定「发给哪个 shard」，真正会挂住的是传输；而且 `proxyHttp` 同时被多租户 gateway（`gateway/index.js`）复用，修在这里两处都得到兜底。env 名 `SHARD_UPSTREAM_TIMEOUT_MS` 沿用 shard 配置前缀，单进程内只有一个路由拓扑，无需按 shard 区分。

## 只计时「尚未应答」

- HTTP：`http.request` 建连后到 response 回调触发之前计时；`up.pipe(res)` 一开始就 `clearTimeout`。这样正常首字节受 30s 约束，而流式响应（SSE、逐字输出）不会被中途切断。
- WS：`connect` 成功**不**清 timer——执行体可以先接受 TCP 再永不回握手，正是本 change 要覆盖的形态；收到上游第一个 `data`（101 或先说话）才视为已应答。握手后的长连接没有超时。

## 超时后的响应

`503` + `Retry-After: 30` + `{"error":"upstream_timeout"}`。`Retry-After` 与 router 的 `RETRY_AFTER_SECS` 同值（30s）；为避免 `router.js ↔ proxy.js` 循环 import，常量在 proxy 内复制并注明镜像来源。超时前先同步调用 `target.onError`（`code: "ETIMEDOUT"`），router 的 `isConnectFailure` 会 mark down，因此**第二个请求在 router 层直接 503，不再拨号**——这正是「第二次直接 503」的验收点。

## 客户端断开 vs 执行体死亡

两处都设 `clientGone`：客户端关闭/出错时置位并中止上游，随后到达的上游错误（例如 destroy 引发的 `ECONNRESET`）在错误处理器里被 `clientGone` 拦下，不调用 `onError`。否则「用户关页面」会被误判为 shard 挂了，造成无辜 30s 冷却。

## 为什么不做 per-target 覆盖字段

最初想在 executor 表里加 `timeoutMs` 方便测试，但 router 的转发调用只挑 `host/port/headers/onError` 四个字段，新字段需要同时改 router 才能生效——等于为一个测试 seams 扩公共契约。测试改为设置 `SHARD_UPSTREAM_TIMEOUT_MS`（读值发生在每次转发，进程内可临时改），只测真实旋钮。

## 已知局限

`proxyBufferedBody`（fd-bot 读 body 后转发）未加超时：router 不走该函数。已经开始应答、中途静默的流也不会被截断——那需要 idle/keepalive 超时，是另一个语义（会误切长轮询），不在本次范围。
