# Proposal

## Why

`gateway/router.js` 的 `healthy(shard)` 只判断 `executors[shard].port` 是否存在。执行体进程死了、节点挂了或网络不可达时，地址表里的 port 仍在，router 于是**持续把用户请求转发进黑洞**：用户拿到的是代理层的连接错误（502 / 连接被重置），而不是路由契约承诺的 `503 + Retry-After`。任务 1.3 的口径是「不静默改道」，但当前连「明确告知该 shard 不可用」都做不到——每次请求都要先付一次失败的连接尝试。

这不是改道问题（改道会打开另一个 shard 的空目录，等同数据丢失，设计 D4 明确禁止），而是**同一个 shard 的失败要尽快、可预期地失败**。

## What Changes

1. **被动健康带冷却**：转发遇到传输层失败（`ECONNREFUSED` / `EHOSTUNREACH` / `ENETUNREACH` / `ETIMEDOUT` / `ECONNRESET` / `EAI_AGAIN` / 超时）时，把该 shard 标记为 unhealthy，冷却期（复用 `RETRY_AFTER_SECS = 30s`）内该 shard 的请求在 router 层直接 `503 + Retry-After`，不再尝试转发。
2. **冷却后放行试探**：冷却到期后 `healthy` 重新为真，第一个请求就是探针；成功则自然恢复，失败则重新计冷却。不引入额外的半开状态机。
3. **可选主动探测**：`SHARD_ACTIVE_PROBE_SECS > 0` 时，入口按周期 `GET <executor>/healthz`，失败标记 down、成功标记 up；未设置/为 0 时保持纯被动。探测超时算 down。
4. **不变量不变**：仍然绝不跨片回退。unhealthy 的 shard 只对自己的用户回 503，响应体只含自己的 shard 索引，不泄漏其他 shard 的地址。

## Impact

- 能力：`cell-gateway`（shard router 侧的健康判定）。
- 文件：`gateway/router.js`（healthy + 冷却状态 + 失败回调）、`gateway/proxy.js`（把上游传输错误报给 target 的 `onError`）、`gateway/router-entry.js`（可选主动探测 + 匿名面 shard 0 健康门）、`scripts/test-cell-router.mjs`（三条新测试）。
- 风险：低。被动标记只在真实传输失败后触发；成功请求不改变状态。router 仍无持久状态，重启只丢失一次已知结论（下一次请求重新判定）。`proxyHttp` 默认没有请求超时，静默挂起的执行体只能靠主动探测发现——这是已知局限，写在 design 里。
