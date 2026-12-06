# Tasks

## 1. 被动健康

- [x] 1.1 `gateway/router.js`：`createRouter` 接受 `now` / `cooldownMs` 注入，闭包维护 `downUntil`，`healthy(shard)` 叠加 `!isDown(shard)`；`health: { isDown, markDown, markUp }` 对外暴露。
- [x] 1.2 `pick()` 的 target 附带 `onError`；仅连接类错误（`ECONNREFUSED`/`EHOSTUNREACH`/`ENETUNREACH`/`ETIMEDOUT`/`ECONNRESET`/`EAI_AGAIN`/超时）mark down。
- [x] 1.3 `gateway/proxy.js`：`proxyHttp`/`proxyBufferedBody` 上游 error 与 `proxyUpgrade` 上游 error 调用 `target.onError`；客户端 socket error 不调用。

## 2. 冷却语义

- [x] 2.1 冷却期（默认 `RETRY_AFTER_SECS * 1000`）内该 shard 请求在 `pick` 阶段返回 `shard_unhealthy` → 503 + `Retry-After`，不进入转发。
- [x] 2.2 冷却到期后 `healthy` 恢复，下一个请求作为探针；失败重新计冷却。
- [x] 2.3 保持不跨片回退：503 体只含自身 shard 索引，无其他 shard 地址。

## 3. 可选主动探测

- [x] 3.1 `gateway/router-entry.js` 导出 `probeShards()`：对每个 executor `GET /healthz`（2s 超时），2xx → `markUp`，否则 → `markDown`。
- [x] 3.2 `SHARD_ACTIVE_PROBE_SECS > 0` 时周期执行（timer `unref`）；未设/0 则纯被动。
- [x] 3.3 匿名面转发到 shard 0 时同样看健康：shard 0 down 则 503 + `Retry-After`。

## 4. 验证

- [x] 4.1 红：新增三测先跑，第二次请求仍转发（502）而非 503。
- [x] 4.2 绿：`node --test scripts/test-cell-router.mjs` 16/16 通过；`node --test scripts/test-router-entry.mjs scripts/test-cell-router-entry.mjs` 12/12 通过。
- [x] 4.3 覆盖三种：失败标记、503 含 `Retry-After` 且不泄漏他片地址、冷却后恢复转发。
- [x] 4.4 `openspec validate add-router-executor-health --strict` 通过。
