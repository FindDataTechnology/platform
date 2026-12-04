# Tasks

## 1. 舰队委托/知识/就绪归属

- [x] 1.1 `fleets.js` 的 `GET /personal-agent/readiness`、`GET/PUT /delegation-policy`、`GET/PUT /knowledge-profile`：带 `fleetId` 的分支先经 `requireOwnedFleetId`（同 `requireOwnedFleet` 判定，未知 404、非 owner 403）。**PUT 另修**：只有 `scope==="fleet"` 才认 `body.fleetId`，cell 作用域一律忽略它（原先 `effective`/`effective2` 用未校验的 `body.fleetId` 读回，`PUT {scope:"cell", fleetId:"victim"}` 会越权读对方委托状/知识画像）。验证：`scripts/test-fleet-ownership-gates.mjs` 10/10 绿 —— A 读写 B 的 fleet 403 且 DB 未写；A 读自己 200；不存在 id 404；`scope:cell+fleetId:victim` 响应不含对方 marker 且对方行不变。
- [x] 1.3 **cell 级策略写门**（本次复审采纳的 gap③）：`requireCellOperator` —— auth off 视请求者为机器 owner；auth on 仅 admin 组或 cell owner（`cellUserEmail`/`runtimeOwnerEmail`）可写 `scope:"cell"` 的 delegation/knowledge；其余 403 `NOT_CELL_OWNER`，策略不动。负例：B（非 admin、非 cell owner）写两条均 403 且 cell 策略逐字节不变；admin 与 cell owner 200。
- [~] 1.2 `fleets-db.js` setter 兜底：**不做**。setter 是持久化层，没有调用方身份可校验；生产调用方只有本文件路由（均已在 1.1 加门）与两处 `requireOwnedFleet` 后的内部写（`fleets.js:3961/4001`）。在此加 owner 参数会把授权语义塞进 DB 层，且需改 40+ 处直接调 setter 的测试。

## 2. 集群 :id 归属

- [x] 2.1 前提修正：`dynamic_clusters` **没有 ownerEmail 字段**（`listByUser` 注释自认「Per-cell store…not (yet) filtered on」），所以不是「比较已有字段」而是必须先加归属。已加 `owner_email` 列（含存量表 ALTER 迁移）、创建时写 `user.email`、`deserialize` 回传；`GET/PATCH/DELETE /:id`、`POST/DELETE /:id/agents` 统一走 `requireOwnedCluster`（非 owner 404，避免 id 探针；admin 放行）。**无主行 fail-closed**：auth on 且无法确定 owner（`ownerEmail` 空且 `cellUserEmail` 空，如 logto 无 CLOUD_MODE）→ 非 admin 一律 404，不再因 falsy 跳过门；auth off 仍视请求者为机器 owner。`listByUser` 只返 `owner_email = ?`，**不返 NULL 行**。验证：`scripts/test-cluster-ownership.mjs` 7/7 绿 —— B 对 A 的 cluster 五条路由全 404 且未改/删；A 自己 200；未登录 401；无主行仅 cell owner 可读；无 cell owner 时无主行对非 admin 404；listByUser 不泄漏 NULL 行。

## 3. revisions owner 门

- [x] 3.1 `server.js` 的 `requireOwner` 不再是常量函数：抽出 `resolveRevisionOwner(req, {authEnabled, runtimeOwnerEmail})`（`server/routes/revisions.js`）；auth off 仍返回机器 owner，auth on 必须带 `req.user.email`，否则 403 `NOT_OWNER`。验证：`scripts/test-revision-routes.mjs` 新增用例 10/10 绿。
  - **残余（已另开 change `fix-revision-deployment-owner-binding`）**：revision 的 `deployment` 键没有 owner 绑定，两个**已登录**用户在共享部署里仍都能操作同一 deployment。本次只消灭了「无身份也恒过」；真 owner 校验需先给 deployment 建 owner 映射。

## 4. 验收

- [x] 4.1 可达性：`openspec/specs/extension-runtime-management`、`auth` 明确存在 shared deployment（多身份同 runtime）；`ctx.authEnabled`（`forward_auth`/`logto`）时 `req.user` 是请求者本人 → 越权可达。per-user cell 不可达，按「潜在」处理。每类已红绿对照。
- [ ] 4.2 真机/沙箱：A/B 两身份互不可读/改舰队授权、集群。附证据。（需部署后跑，未做；revisions 见 3.1 残余 / 新 change）
