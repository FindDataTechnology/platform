# Proposal

## Why

共享多用户部署下，几处资源路由缺归属门，而同仓姊妹路由已做（「A 有、B 漏」的干净判据）。仅共享部署触发（per-user cell 不可达），但平台保留该形态。

1. **舰队委托/知识/就绪路由无 `requireOwnedFleet`。** 同文件 `fleets.js:934 requireOwnedFleet`（校验 `fleet.ownerEmail === user.email`）被大量路由调用；但 `GET /personal-agent/readiness`、`GET/PUT /delegation-policy`、`GET/PUT /knowledge-profile` 从 query/body 拿 `fleetId` 直接读/写 DB，`setFleetDelegationPolicy`/`setFleetKnowledgeProfile` 内部也不校验 owner。可跨用户读别人舰队委托授权与知识画像；`PUT /delegation-policy` 更写别人的「代理能替主人决定什么」信任决定。
2. **集群 `/:id` 读写删无归属校验。** `clusters.js:384` `/user/:email` 明确 `user.email !== requestedEmail → 403`、`/mine` 按 user 过滤；但 `GET/PATCH/DELETE /api/clusters/:id` 与 `/:id/agents` 只按 id 取集群，不校验 `cluster.ownerEmail`。可按 id 读/改/删/加岗别人的动态集群。
3. **`requireOwner` 是常量函数。** `server.js:704` 注入 `requireOwner: () => ({ email: ctx.runtimeOwnerEmail … })` 忽略 `req` → 门恒过；`revisions.js` 的 POST/promote/rollback 注释称「same owner gate as the rest of the fleet surface」，但舰队门是按请求身份校验的。共享部署下任何登录用户可 promote/rollback 部署修订（可致部署回退）。

## What Changes

- fleet 委托/知识/就绪路由：凡带 `fleetId` 的分支先校验 owner（复用 `requireOwnedFleet` 语义，抽出按 id 校验的小函数）。
- clusters `/:id` 五条：取到 cluster 后比较 `cluster.ownerEmail`（404/403），与 `/user/:email` 同判定。
- revisions：`requireOwner` 注入改为基于 `resolveUser(req)`（auth off 用 `ctx.runtimeOwnerEmail`，auth on 比 `req.user.email`），或复用舰队 owner 谓词。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复共享部署归属门，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/routes/fleets.js`、`clusters.js`、`server.js`、`server/routes/revisions.js`、`fleets-db.js`。
- 影响人群：共享多用户部署（越权读/改舰队授权、集群、部署修订）。

**Non-goals**：不改 per-user cell 拓扑；不改 gate 的 auth-off 语义。
