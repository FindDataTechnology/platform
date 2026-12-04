# Tasks

## 1. 收紧 deployer-entries

- [x] 1.1 `server/routes/memory.js`：要求 `req.user.email`（未登录 401）；只收 `fleetId`，根由 `coordinateOf(fleetId, ...)` 推导为**舰队根 `d-<fleetId>`**（不是 pack 根），并要求 `fleet.ownerEmail === req.user.email`（否则 404）。验证：`scripts/test-memory-deployer-ownership.mjs` 6/6 绿（含一条隔离 owner 门的用例：下游 fetch 即使对任意根返回 200，非 owner fleet 也 404 且零调用；无 owner 行同样 404） —— 未登录 401、`rootKey`/`packId` 均 400 且零上游调用、非 owner fleet 404、**A/B 同 pack 两个舰队读到的 rootKey 分别是 `d-f-owner`/`d-f-other`（不是同一份）**、本人 fleet 200。
- [x] 1.2 与 `policy`(:286) 同款写法（要求登录 + 推导根）；web 调用面同步改为传 `fleetId`（`web/src/api/memory.ts`、`MemoryDrawer.tsx`、`FleetsPage.tsx`）。策略/声明面仍按 `packId`（那是 pack 级文档，不是记忆数据）。
- [x] 1.3 fd-memory 侧核实：平台/runner 令牌在 `GET /memory` 确实**可读任意 `u-` 根**（`fd-memory/src/http.ts` platform 分支只要求显式 `rootKey`，不做根前缀限制）。这是平台令牌的既定信任层（README 称 platform 为 admin bootstrap、deployer 映射由调用方负责），故不改 fd-memory；双层防御落在 paas：根由舰队推导、不把调用方给的根透传。**残余风险**：任何持有 platform token 的调用方仍可读所有根，token 必须留在受信面。

## 2. 验收

- [x] 2.1 红绿对照：`node --test scripts/test-memory-deployer-ownership.mjs`，5/5 绿（含「两用户同 pack 各读各自」负例）。
- [x] 2.2 真机（2026-12-04，已上产）：在役镜像 `sha-8abb114`（baseCommit `0e48a6141`，修复 `a8858a37f/acf481292` 均在其中），pod `platform-6cc5ddc4bc-jhcvd` 3/3。以 real 身份 `aloadtree@gmail.com` 对 cell `1da519d4c1c0bf89` 打 `GET /api/memory/deployer-entries`：
  - 本人 fleet `fleet_1792727750952_9ik9fj` → **200**（返回本人记忆 items）。
  - 临时建一条 owner=`intruder-probe@example.com` 的 fleet 行（同一 cell，测毕即删）→ **404** `{"error":"Fleet not found","code":"not_your_fleet"}`（非 owner 不泄漏存在、零透传调用）。
  - 不存在 fleet → **404**；`fleetId` 缺/形状非法 → **400** `fleet_id_invalid`；无会话（curl 无 cookie）→ **401**。
  - rootKey 由 `coordinateOf(fleetId,"shared")` = `d-<fleetId>` 推导（成员令牌按 `d/<fleetId>/<memberId>` 铸），故两个 fleet 的根天然不同；同 pack 双 fleet 的「各读各自」负例由 2.1 单测钉住。
