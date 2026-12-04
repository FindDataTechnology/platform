# Tasks

## 1. 收紧 deployer-entries

- [x] 1.1 `server/routes/memory.js`：要求 `req.user.email`（未登录 401）；只收 `packId`，rootKey 由 `packMemoryRootKey(packId)` 推导；并要求该 pack 属于当前用户（`findFleetByTemplate(packId, email)`，无则 403 `not_your_pack`）。验证：`scripts/test-memory-deployer-ownership.mjs` 4/4 绿 —— 未登录 401、`rootKey=u-<他人>`/`rootKey=d-<别的 pack>` 均 400 且零上游调用、非 owner pack 403、本人 pack 读 `d-<packId>` 200。
- [x] 1.2 与 `policy`(:286) 同款写法（要求登录 + 推导根），并复用其 `packMemoryRootKey` 边界；web 调用面同步改为传 `packId`（`web/src/api/memory.ts`、`MemoryDrawer.tsx`）。
- [x] 1.3 fd-memory 侧核实：平台/runner 令牌在 `GET /memory` 确实**可读任意 `u-` 根**（`fd-memory/src/http.ts` platform 分支只要求显式 `rootKey`，不做根前缀限制）。这是平台令牌的既定信任层（README 称 platform 为 admin bootstrap、deployer 映射由调用方负责），故不改 fd-memory；双层防御落在 paas：不再把调用方给的根透传。**残余风险**：任何持有 platform token 的调用方仍可读所有根，token 必须留在受信面。

## 2. 验收

- [x] 2.1 红绿对照：新用例先红后绿（`node --test scripts/test-memory-deployer-ownership.mjs`，4/4）。
- [ ] 2.2 真机：A 账号用 B 的 packId → 403；A 读自己 pack → 200。附证据。（需部署后以两身份跑，未做）
