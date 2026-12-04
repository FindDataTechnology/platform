# Proposal

票据: finddata-92

## Why

两个 `fromGateway` 门在 `CELL_GATEWAY_SECRET` 未配置时**直接放行**：

- `server/routes/binding-mint.js:28-40`：`return !secret || header === secret`。secret 未设 ⇒ 任何能到达该端口的调用者都能调用 `/api/gateway/binding-mint(-batch)`，由 **body.email** 指定受害者，替其铸造 connector 绑定密钥并把 `secretValue` 返回给调用者。
- `server/routes/gateway-turn.js:43-52`：同一 fail-open，且 owner 取自可伪造的 `x-forwarded-email`。secret 未设 ⇒ 调用者可凭一个自报 header 让运行时以任意 fleet 主人身份跑一轮。

这正是「未配置即无门」的形态：安全控制缺失被当成「无此控制」。身份也随之来自调用者自选的 body/header，而不是一个已认证的网关通道。

## What Changes

1. **未配 secret 一律拒绝（fail-closed）**：两个路由的网关门在 `CELL_GATEWAY_SECRET` 为空时返回 401，不再放行。单进程市场面本来就在本地铸造（`deployment-bindings.js` 的 local 分支），不经过这两个 HTTP 门，因此不受影响。
2. **身份取自网关已认证的口令对**：gateway 转发时同时写入 `x-forwarded-email` 与 `x-cloud-gateway-secret`（`gateway/index.js:1095-1097`）。路由先做常数时间 secret 比较，通过后从 `x-forwarded-email` 取身份；body 里的 `email` 不再作为身份来源。
3. **共用比较实现**：复用 `server/auth.js` 的 `secretMatches`，避免每个门各写一份 `===` 比较。

## Impact

- 文件：`server/routes/binding-mint.js`、`server/routes/gateway-turn.js`。
- 风险：低且面向正确性——托管 cell 的网关始终带 secret；未配 secret 的托管 cell 本就不该开放这条门。要回归：真实用户浏览器无法直连这条门；gateway 带 secret + `x-forwarded-email` 可正常铸造/跑轮。
- 负例自证：不设 secret、伪造 `x-forwarded-email` 与 body.email ⇒ 401，且没有任何密钥铸造或回合运行。
