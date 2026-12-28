---
lane: fix
stories:
  - us-yz-audit-trail
---

# yizuo 团队动作审计轨迹证据：us-yz-audit-trail

## Stories

- `us-yz-audit-trail` — 团队动作有审计轨迹——谁在何时改了什么：对团队编制、角色与 cadence 的每次变更都有带操作者的记录，出问题能追到人和时间。

## Why

`product-blueprints/yizuo.yaml` 的 `us-yz-audit-trail` 的审计存储与读面已在基线落地
（pkt-064）：`server/routes/fleets-db.js` 的 `fleet_audit_trail` 表与
`appendFleetAudit` / `listFleetAuditTrail` / `getLatestFleetAudit`，`server/routes/fleets.js` 的
`GET /:id/audit-trail`（含 `latest` / `latestMatchesCurrent` / `current` 对账字段，支持
`field`/`category`/`action`/`actor`/`memberId` 过滤与 `order=asc|desc`）。

但对照蓝图验收场景核验时发现两个缺口：

1. `PATCH /:id/members/:mid`（cadence / 岗位名 / 角色类字段的写面）以及创建、删除、暂停/恢复等
   member 写路由调用 `db.updateMember` / `db.createMember` / `db.deleteMember` 时没有传
   `auditMeta(req, ...)`，审计记录的 `actor` / `via` 为 `null`——满足不了 A1「两条记录含操作者」；
2. 蓝图故事没有挂任何活跃/已归档载体 change，也没有 `acceptance.yaml` 场景声明，
   实时缺口扫描因此持续把该故事列为 story gap（`no_linked_change`、`evidence_missing`）。

本 change 只做最小补齐：把认证操作者（`auditMeta`）接到 member 写路由，新增可执行场景测试
`test/team-audit-trail.test.mjs`（真实 express loopback + 真实 sqlite）、在
`scripts/test-yizuo-stories.mjs` 增补 A1/A2 探针、补故事证据载体与蓝图双侧登记；
不重复实现审计存储/读面，不修改故事正文与 `status: draft`（不手改 verified），不改历史归档。

## What Changes

1. `server/routes/fleets.js`：为成员写路由补传 `auditMeta(req, ...)`——`PATCH /:id/members/:mid`、
   `POST /:id/members`、`DELETE /:id/members/:mid`（含子岗改挂）、`POST /:id/members/:mid/pause`、
   `POST /:id/members/:mid/resume`、`POST /:id/members/:mid/swap`、`POST /:id/deputy`、
   `DELETE /:id/members/:mid/rbac` 与决策批准的 carrier 更新；每条审计记录因此带操作者邮箱与写入口。
2. 新增 `test/team-audit-trail.test.mjs`：A1 断言两次不同操作者的 cadence 修改在审计轨迹中
   有两条记录，含操作者、时间与前后值且 `seq` 升序正确；A2 断言最新一条审计的 before/after
   与当前团队状态（含改岗名后）逐字段吻合、`latestMatchesCurrent === true`；另覆盖创建/改岗名/
   暂停恢复/删除的 roster 与 role 记录同样带操作者。
3. `scripts/test-yizuo-stories.mjs`：新增 `us-yz-audit-trail.A1` / `.A2` 场景探针，
   以 `node --test --test-name-pattern=^A1:` / `^A2:` 真跑 `test/team-audit-trail.test.mjs`。
4. 新增 `openspec/changes/yizuo-audit-trail-evidence/acceptance.yaml`（2 条
   `command-succeeds` 声明）与 `specs/yizuo-audit-trail-evidence/spec.md` 规格增量。
5. `product-blueprints/yizuo.yaml`：为 `us-yz-audit-trail` 登记
   `links.changes: [yizuo-audit-trail-evidence]`，version 7→8、updated 置 2026-12-29、
   追加 history v8 说明；故事正文、acceptance 与 `status: draft` 保持不变。

## 判据口径

- `node scripts/test-yizuo-stories.mjs --story us-yz-audit-trail --scenario A1`
  → `pass us-yz-audit-trail.A1`（exit 0）；
- `node scripts/test-yizuo-stories.mjs --story us-yz-audit-trail --scenario A2`
  → `pass us-yz-audit-trail.A2`（exit 0）；
- `node --test test/team-audit-trail.test.mjs` → 3/3 通过；
- `node scripts/check-story-acceptance-decl.mjs yizuo-audit-trail-evidence`
  → 2 scenario declaration(s) valid；
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`
  → strict 通过（version 8）；
- `openspec validate yizuo-audit-trail-evidence --strict` → valid。

## 非目标与证据边界

- 不改 `fleet_audit_trail` 表结构与读面响应形状；不新增前端页面。
- 不手改 blueprint 故事 `status` 为 verified；不改历史归档或台账。
- 验证覆盖 A1/A2 两条场景与 roster/role 主写路由；不覆盖外部 webhook/脚本直连 db 的旁路写入。