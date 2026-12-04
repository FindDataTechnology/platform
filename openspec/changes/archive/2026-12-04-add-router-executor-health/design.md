# Design

## 状态放哪

`downUntil: Array<number>` 放在 `createRouter` 闭包里，与 `executors` 同生命周期。router 的设计前提是「不持有 cell 状态」（D2），这里是**可重建的运行态观察**，不是真源：重启后丢失，下一次转发失败会重新学到。不落盘，避免 router 变成第二个注册表。

## 失败如何抵达 router

`forwardHttp` / `forwardUpgrade` 是注入的，错误由 `gateway/proxy.js` 内部消费（`respondCellDown`）。router 看不到。因此 `pick()` 在返回 target 时附带 `onError` 回调，proxy 在**上游**传输错误时调用它。客户端 socket 错误不调用（那不是执行体死亡的证据）。`onError` 只对连接类错误 mark down；请求级错误（cell 自己回了 5xx）不算。

## 为什么冷却即半开

`healthy(shard) = port 存在 && now() >= downUntil[shard]`。冷却期内 false → 503；到期后 true → 放行。放行的第一个请求若仍失败，`onError` 重新写 `downUntil`。不需要 `half-open` 第三态，也不需要定时器。契约要求的「冷却后放行试探」由此自然满足。

## 主动探测

`SHARD_ACTIVE_PROBE_SECS` 驱动 `setInterval`（`unref()`，不阻止进程退出），调用 `probeShards()`：对每个有 port 的 executor 发 `GET /healthz`，2s 超时，非 2xx 或异常 → `markDown`，2xx → `markUp`。env 未设或 <= 0 时完全不启动。

## 已知局限

`proxyHttp` 没有设置 `socket` 超时。一个接受连接但永不响应的执行体不会触发 `upstream.on("error")`，被动健康学不到。主动探测（带 `AbortSignal.timeout`）覆盖这一形态；纯被动部署下该形态仍会挂住请求。这是本次不扩的地方——加请求超时是另一个语义变更（会切断长轮询），留给需要它的 change。
