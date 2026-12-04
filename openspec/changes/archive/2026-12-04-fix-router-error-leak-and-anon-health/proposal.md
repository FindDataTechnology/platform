# Proposal

## Why

独立复核登记了两处相邻的 router 缺口，都不改变路由决策，只影响失败面的正确性：

1. **错误信息泄漏**：`gateway/proxy.js` 的 `respondCellDown` 把上游 `err.message` 原样放进客户端响应体。执行体不可达时 Node 的传输错误形如 `connect ECONNREFUSED 127.0.0.1:3123`，客户端因此学到本片执行体的回环地址与端口——这是基础设施细节，不属于对外契约。
2. **匿名面学不到 shard 0 故障**：`gateway/router-entry.js` 把匿名流量（页面/静态/`/api/config`/`/healthz`）直接转发到 shard 0，但没有像认证路径那样传 `onError`。shard 0 的连接失败不会触发被动健康标记，匿名请求会持续付费尝试失败连接，而不是在冷却期内快速 `503 + Retry-After`。

两处同属「失败面与认证路径不一致」，合成一条 change。

## What Changes

1. `respondCellDown` 的 JSON 分支对客户端只回通用文案 `Cell unavailable`；具体错误（脱敏 `host:port` 后）仅写服务端日志。导航请求的 HTML 恢复壳不变。
2. 匿名转发 shard 0 时传入与认证路径同款的 `onError`：仅连接类错误（`isConnectFailure`）把 shard 0 标记 unhealthy；随后匿名请求在冷却期内由已有的健康门回 `503`。
3. 新增测试：失败响应体不含 `127.0.0.1:<port>`、日志含错误类型但地址已脱敏、匿名转发失败后 shard 0 被标记且第二次请求不再转发。

## Impact

- 能力：`cell-gateway`（失败响应与被动健康）。
- 文件：`gateway/proxy.js`、`gateway/router.js`（导出 `isConnectFailure`）、`gateway/router-entry.js`、`scripts/test-proxy-cell-down.mjs`（新增）、`scripts/test-cell-router-entry.mjs`（新增一测）。
- 风险：低。客户端错误文案变短（无细节），但状态码与错误键不变；匿名面只有真实连接失败才标记 shard 0，请求级错误（执行体自己回 5xx）不标记。
