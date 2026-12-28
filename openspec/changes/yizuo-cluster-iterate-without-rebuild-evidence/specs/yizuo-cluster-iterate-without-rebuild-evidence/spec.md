# yizuo-cluster-iterate-without-rebuild-evidence Specification

## Purpose
锁定 `us-yzc-iterate-without-rebuild` 故事的两条验收场景判据：运行中的团队新增成员（换一个能力域）时其余成员运行不中断、新成员按其角色进入值守（A1）；每次编排变更留有操作者与理由可追溯（A2），作为 `yizuo-cluster-iterate-without-rebuild-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: us-yzc-iterate-without-rebuild 的验收以运行中团队的增量编排实现、HTTP 路由与变更记录为证据源

yizuo-cluster 蓝图的 `us-yzc-iterate-without-rebuild` SHALL 以随包能力域目录
`site-plaza/capability-domains.json`、`lib/capability-domain-team.js` 的
`applyCapabilityDomainTeamChange` 与 `server/routes/capability-domain-teams.js` 的增量编排
HTTP 面（`POST /:id/members`、`PATCH /:id/members/:memberId`、
`DELETE /:id/members/:memberId`、`GET /:id/changes`）为验收对象；判据 MUST 是可执行断言，
其余成员值守起点被重置、新成员未按角色进入值守、或编排变更未留操作者/理由即被接受时
MUST 具名报红。

#### Scenario: 运行中团队增删成员/换域不中断其余成员

- **WHEN** 运行 `node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-iterate-without-rebuild --scenario A1`
- **THEN** 退出 0：纯函数与真实 HTTP（express loopback + sqlite 落盘）路径上，运行中团队
  新增成员 / 替换能力域 / 移除成员后团队保持 `on_duty`，未改动成员的 `dutySince` 与团队
  `duty.startedAt` 不变（其余成员运行不中断），新增/换域成员在变更时刻按自己的角色与能力域
  进入值守（`dutySince` = 变更时刻，含真实目录 label），`duty.memberIds` / `duty.domains`
  同步；变更记录动作/操作者/理由与变更一致

#### Scenario: 编排变更记录留有操作者与理由可追溯

- **WHEN** 运行 `node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-iterate-without-rebuild --scenario A2`
- **THEN** 退出 0：缺 `operator` 的变更被拒（`missing_operator`），缺 `reason` 的变更被拒
  （`missing_reason`）且不修改原团队；成功变更的记录含 `action` / `operator` / `reason` /
  `at` / `before` / `after`；HTTP `GET /api/capability-domain-teams/:id/changes` 读回成功变更
  （seq=1，操作者为当前用户、理由一致、成员指向正确），缺理由 400 与运行中换入不可用能力域
  409 的失败变更均不留记录

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-cluster-iterate-without-rebuild-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo-cluster.yaml` 的
  `us-yzc-iterate-without-rebuild` 的 `links.changes` 含
  `yizuo-cluster-iterate-without-rebuild-evidence`，且 status 仍为 ready（不手改 verified）