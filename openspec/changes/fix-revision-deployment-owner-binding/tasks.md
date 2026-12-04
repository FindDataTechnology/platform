# Tasks

## 1. deployment 归属

- [ ] 1.1 `lib/revision-store.js`：记录 `owner_email`（含存量表 ALTER 迁移）；`record` 写入 owner。
- [ ] 1.2 `server/routes/revisions.js`：GET/POST/promote/rollback 在身份门后校验
  `deployment.ownerEmail === owner.email`（admin 可越过），非 owner 404。未知归属的存量
  deployment 在共享部署 fail-closed（仅 admin / cell owner）。
- [ ] 1.3 验证：A/B 两身份对同一 deployment，B 的 create/promote/rollback 全 404 且状态不变；
  A 自己 200。

## 2. 验收

- [ ] 2.1 红绿对照（共享部署 auth-on）。
- [ ] 2.2 真机：两身份互不可操作同一 deployment，附证据。
