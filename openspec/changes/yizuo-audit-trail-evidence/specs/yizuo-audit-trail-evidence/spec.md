# yizuo-audit-trail-evidence Specification

## Purpose

锁定 yizuo 蓝图 `us-yz-audit-trail`（团队动作有审计轨迹——谁在何时改了什么）两条验收场景的
证据口径：团队 cadence 被不同操作者修改两次后，审计轨迹含操作者、时间与前后值且顺序正确（A1）；
最新一条审计的前后值与当前团队状态吻合、无账实不符（A2）。证据以 `server/routes/fleets.js` +
`server/routes/fleets-db.js` 的真实 HTTP 路由、真实 sqlite 团队存储与
`scripts/test-yizuo-stories.mjs` 的 A1/A2 场景探针（`test/team-audit-trail.test.mjs`）为准，
并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: us-yz-audit-trail 的验收以真实路由写面与真实 sqlite 审计记录为证据源

yizuo 蓝图的 `us-yz-audit-trail` SHALL 以 `server/routes/fleets.js` 的成员写路由
（`PATCH /api/fleets/:id/members/:mid` 等）经 `auditMeta(req, ...)` 写入
`fleet_audit_trail` 的记录及 `GET /api/fleets/:id/audit-trail` 读面为证据对象；判据 MUST 是
可执行断言：审计记录缺少操作者、时间或前后值，`seq` 顺序错误，或最新一条审计与当前团队状态
不一致（`latestMatchesCurrent !== true`）时，MUST 具名报红。

#### Scenario: cadence 被两个不同操作者修改两次后，审计轨迹两条记录含操作者、时间与前后值且顺序正确

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-audit-trail --scenario A1`
- **THEN** 退出 0：在隔离临时数据目录启动真实 express 路由与 sqlite 团队库后，owner 与
  operator（经 `PUT /api/fleets/:id/member-roles/:email` 真实分配）先后两次
  `PATCH /api/fleets/fleet-audit/members/member-1` 修改 cadence；`GET /api/fleets/fleet-audit/audit-trail?field=cadence`
  返回 `count: 2` 且默认 `order: "asc"`，两条记录分别带两位操作者邮箱（`actor`/`operator`）、
  有效时间戳（`ts`/`timestamp`）、前后 cadence 值（第二条 `before` 等于第一条 `after`），
  且 `seq` 严格递增；`?order=desc` 返回同一批记录的最新在前。

#### Scenario: 最新一条审计的前后值与当前团队状态吻合，无账实不符

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-audit-trail --scenario A2`
- **THEN** 退出 0：两次 cadence 修改后读回审计轨迹与 `GET /api/fleets/fleet-audit` 当前团队状态，
  `latest.after` 与当前成员 cadence 逐字段深等、`latest.before` 等于上一条记录的 `after`
  （审计链无断点）、`latestMatchesCurrent === true`；再修改岗位名（role 类变更）后，
  最新审计 `field: "title"`、`before`/`after` 与当前成员 title 吻合且 `latestMatchesCurrent === true`。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-audit-trail-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的 `us-yz-audit-trail`
  的 `links.changes` 含 `yizuo-audit-trail-evidence`，且 status 仍为 draft（不手改 verified）。