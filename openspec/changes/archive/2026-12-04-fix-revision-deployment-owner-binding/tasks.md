# Tasks

## 1. deployment 归属

- [x] 1.1 `lib/revision-store.js`：记录 `owner_email`（含存量表 ALTER 迁移）；`record` 写入 owner。
  - `runtime_revisions` 建表加 `owner_email TEXT`；开库时 `PRAGMA table_info` 检查缺列则 `ALTER TABLE ... ADD COLUMN owner_email TEXT`（**不回填**：旧行保持 NULL，交路由 fail-closed）。`record` 既存 `revision.ownerEmail`；upsert 用 `COALESCE(excluded.owner_email, owner_email)`，重写历史不抹 owner。新增 `ownerOf(deployment)`：无行→`undefined`、有行无 owner→`null`、有 owner→email。
- [x] 1.2 `server/routes/revisions.js`：GET/POST/promote/rollback 在身份门后校验 `deployment.ownerEmail === owner.email`（admin 可越过），非 owner 404。未知归属的存量 deployment 在共享部署 fail-closed（仅 admin / cell owner）。
  - `gate()` 先 `requireOwner`（无身份 403），再查 `store().ownerOf(deployment)`：`undefined`（未认领）→ 放行并由本次 create 绑定；`existing===email` → 放行；否则 admin（`isAdmin(req)`）→ 放行；legacy `null` 仅 `cellOwnerEmail` 放行；其余 **404 `DEPLOYMENT_NOT_FOUND`**（不泄漏存在）。POST create 写 `rev.ownerEmail = owner.email`。`server.js` 接线传 `isAdmin`（`ctx.isAdminUser`）与 `cellOwnerEmail`（`ctx.runtimeOwnerEmail`）。
- [x] 1.3 验证：A/B 两身份对同一 deployment，B 的 create/promote/rollback 全 404 且状态不变；A 自己 200。
  - `scripts/test-revision-routes.mjs`：新增「第二身份 GET/promote/rollback 同一 deployment 全 404 `DEPLOYMENT_NOT_FOUND`、bound owner 仍 200」「admin 越过门 200」两用例，全套 12/12 绿。

## 2. 验收

- [x] 2.1 红绿对照（共享部署 auth-on）：先跑改前的代码，第二身份 `GET /api/revisions/:deployment` 返回 **200**（越权可读），断言 404 失败（`200 !== 404`）；应用 1.1/1.2 后同一用例转 **404**，12/12 绿。红绿均留证据。
- [ ] 2.2 真机：两身份互不可操作同一 deployment，附证据。**BLOCKED（2026-12-04）**：①本 change 代码尚未上产（在役镜像 `sha-8abb114` 为实施前）；②live 拓扑下非 owner 分支结构不可达——`aloadtree` 是 platform-admin（admin 越过门）、且 cell 按 email 一户一 cell 无第二共享用户。判据已在 2.1 以真实路由处理器 + 两身份 A/B 证明。**不强勾 live。**
