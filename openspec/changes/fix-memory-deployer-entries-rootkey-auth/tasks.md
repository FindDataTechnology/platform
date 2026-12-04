# Tasks

## 1. 收紧 deployer-entries

- [ ] 1.1 `server/routes/memory.js:244`：要求 `req.user.email`（未登录 401）；rootKey 只允许由 packId 推导（`packMemoryRootKey(packId)`）或按 fleet.ownerEmail 校验；禁止裸 `req.query.rootKey` 透传；越权 403。验证：传 `rootKey=u-<他人邮箱>` 被拒；本人 pack 的推导根可读。
- [ ] 1.2 与 `policy`(:286) 同款写法，复用其门。
- [ ] 1.3 在 fd-memory 侧确认平台令牌是否应读 `u-` 根；若不应，收紧为双层防御。

## 2. 验收

- [ ] 2.1 红绿对照：先写「任意登录用户带他人 rootKey 读成功」的失败用例，再修到绿（401/403）。
- [ ] 2.2 真机：A 账号用 B 的 rootKey → 403；A 读自己 pack 根 → 200。附证据。
