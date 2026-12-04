# Proposal

## Why

`GET /api/memory/deployer-entries?rootKey=<任意>` 不校验身份/归属，直接用**部署级平台令牌**（`CELL_MEMORY_PLATFORM_TOKEN`，可读所有根）向 fd-memory `/memory?rootKey=` 取数。任何登录用户把 `rootKey` 换成 `u-<别人的邮箱>` 或别的 `d-<packId>` 就能读别人的记忆（永忆长期记忆，含业务内情）。

同文件姊妹路由已做、此路由漏做：
- `server/routes/memory.js:244` `deployer-entries`：取 `req.query.rootKey` 原样透传，无 `req.user`、无归属校验。
- `memory.js:286` `GET /api/memory/policy`：显式 `if (!req.user?.email) return 401`，且**只收 packId、rootKey 由 `packMemoryRootKey(packId)` 推导**，注释明写「让调用方自己指定 rootKey 就等于让它指定写进谁的 store…这条比邻居更严」。
- `memory.js` 的 `entries`（person 令牌按本人 email）、`declaration`（登录+推导）同款。

**触发不止共享部署**：fd-memory 是跨 cell 的共享后端，按 rootKey 选根——**每用户 cell 也触发**。

## What Changes

- `deployer-entries` 改成与 `policy` 同款：要求 `req.user.email`；rootKey 只允许由 packId 推导（或按 fleet.ownerEmail 校验），禁止裸 rootKey；未登录 401、越权 403。
- 在 fd-memory 侧确认平台令牌 + `u-` 根的可读性边界，必要时收紧（若平台令牌本不该读 `u-` 根，双层防御）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复 memory 读面跨用户越权，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/routes/memory.js`、可能 `fd-memory` 侧令牌/根边界。
- 影响人群：所有用户（跨用户读私有记忆），每用户 cell 也触发。

**Non-goals**：不改 fd-memory 的存储/分区模型；不改 person 令牌路由。
