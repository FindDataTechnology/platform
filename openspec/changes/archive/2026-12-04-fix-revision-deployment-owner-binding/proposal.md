# Proposal

## Why

`fix-shared-deployment-ownership-gates` 把 revisions 的 `requireOwner` 从常量函数改成了
按请求解析身份（auth off = 机器 owner；auth on 必须 `req.user`，否则 403）。但这只是
**认证**门：`runtime_revisions.deployment` 是一个调用方给的 path 段，没有 owner 绑定
（`lib/revision-store.js` 注释设想 deployment = pack id (+ owner)，但路由只接一个段），
所以共享部署里两个**已登录**用户仍都能对同一 deployment 做 create/promote/rollback。

这是已知安全缺口：修订回退会改变部署的生效配置，不应由任意登录用户触发。

## What Changes

- 给 deployment 建立 owner 归属：
  - 写入时记录 `owner_email`（首次 create 时由 `resolveUser(req)` 写入，后续 promote/
    rollback 与 create 同 owner 才放行）；
  - 或把 deployment 解析到它所属的 fleet（deployment id ↔ fleet.id / sourceTemplate.packId
    + owner），复用 `fleet.ownerEmail` 谓词。
  - 旧行没有 owner：共享部署下按 fail-closed 处理（仅 admin / cell owner），并在
    release 注明不可回填。
- `/api/revisions/:deployment` 的 GET/POST/promote/rollback 在认证门之后加资源归属门；
  非 owner 统一 404（不泄漏 deployment 是否存在）。

## Impact

- `lib/revision-store.js`（schema + owner 列/迁移）、`server/routes/revisions.js`、
  `server.js` 的 `resolveRevisionOwner` 接线、可能的 `fleets-db`.
- 影响人群：共享多用户部署（promote/rollback 越权）。

**Non-goals**：不改 revision 内容身份（fingerprint）语义；不改 per-user cell 拓扑。
