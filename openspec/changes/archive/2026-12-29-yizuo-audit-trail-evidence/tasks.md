# Tasks: yizuo-audit-trail-evidence

## 1. 故事证据载体与操作者接线

- [x] 1.1 核验既有实现（基线已有）：`server/routes/fleets-db.js` 的 `fleet_audit_trail` 表、`appendFleetAudit` / `listFleetAuditTrail` / `getLatestFleetAudit`，`server/routes/fleets.js` 的 `GET /:id/audit-trail` 读面（含 `latest` / `latestMatchesCurrent` / `current` 对账字段）；发现 member 写路由未传 `auditMeta`，导致 cadence 等变更的 `actor` 为 null
- [x] 1.2 `server/routes/fleets.js`：为 `PATCH /:id/members/:mid`、`POST /:id/members`、`DELETE /:id/members/:mid`（含子岗改挂）、`POST /:id/members/:mid/pause` / `resume` / `swap`、`POST /:id/deputy`、`DELETE /:id/members/:mid/rbac` 与决策批准的 carrier 更新补传 `auditMeta(req, ...)`
- [x] 1.3 新增 `test/team-audit-trail.test.mjs`（真实 express loopback + 真实 sqlite）：A1 两次不同操作者改 cadence 的记录/操作者/时间/前后值/顺序；A2 最新审计与当前状态逐字段吻合；另覆盖创建/改岗名/暂停恢复/删除的 roster 与 role 记录带操作者
- [x] 1.4 `scripts/test-yizuo-stories.mjs` 增加 `us-yz-audit-trail.A1` / `.A2` 场景探针，以 `--test-name-pattern=^A1:` / `^A2:` 真跑 `test/team-audit-trail.test.mjs`
- [x] 1.5 新增 `acceptance.yaml`（2 条 `command-succeeds` 声明）与 `specs/yizuo-audit-trail-evidence/spec.md`
- [x] 1.6 在 `product-blueprints/yizuo.yaml` 为 `us-yz-audit-trail` 登记 `links.changes: [yizuo-audit-trail-evidence]`，version 7→8、updated 置 2026-12-29 并追加 history v8（故事正文、acceptance 与 status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-audit-trail --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 运行 `node --test test/team-audit-trail.test.mjs`，3/3 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-audit-trail-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`、`openspec validate yizuo-audit-trail-evidence --strict`、`git diff --check`

## Workflow follow-up

- 归档时把 `specs/yizuo-audit-trail-evidence/spec.md` 合并到 `openspec/specs/yizuo-audit-trail-evidence/spec.md`；故事 status 保持 draft，由 Tide gate/证据链判定 verified。