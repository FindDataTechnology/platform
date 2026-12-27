# yizuo-cluster-compose-team-evidence Specification

## Purpose

锁定 `us-yzc-compose-team` 故事的两条验收场景判据：真实能力域目录按角色组队（每成员绑定角色+能力域、角色唯一）后经纯函数与 HTTP 路由启动进入值守 `on_duty`（A1）；成员引用不可用能力域时启动显式报 `member_config_missing` 并点名成员 id/角色/能力域、团队保持 `stopped` 不冒充完整（A2），作为 `yizuo-cluster-compose-team-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: us-yzc-compose-team 的验收以真实能力域目录、组队/启动实现与 HTTP 路由为证据源

yizuo-cluster 蓝图的 `us-yzc-compose-team` SHALL 以随包能力域目录
`site-plaza/capability-domains.json`、`lib/capability-domain-team.js` 的
compose/present/start 与 `server/routes/capability-domain-teams.js` 的 HTTP 面
为验收对象；判据 MUST 是可执行断言，成员缺角色/能力域绑定、启动未进入
`on_duty`、或不可用能力域仍被启动时 MUST 具名报红。

#### Scenario: 可用能力域按角色组队并启动进入值守

- **WHEN** 运行 `node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-compose-team --scenario A1`
- **THEN** 退出 0：真实目录归一化出可用能力域；按角色组建的团队每个成员绑定
  角色 + 能力域（含目录 label 且域可用），团队内角色唯一；启动返回
  `status=on_duty`、`duty.startedAt/memberIds/domains` 完整；HTTP
  `GET /api/capability-domain-teams/domains`、`POST /api/capability-domain-teams`（201）、
  `POST /api/capability-domain-teams/:id/start`（200）与 `GET .../:id` 读回一致

#### Scenario: 不可用能力域成员启动被拒且不冒充完整

- **WHEN** 运行 `node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-compose-team --scenario A2`
- **THEN** 退出 0：含不可用能力域成员的团队组队时带 `member_config_missing` warning，
  启动返回 `ok=false` / `code=member_config_missing`，`missingMembers` 与 `error`
  点名成员 id / 角色 / 能力域，团队保持 `stopped` 且 `duty=null`；HTTP 启动返回
  409 且落盘读回仍为 `stopped`（无部分启动状态）

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-cluster-compose-team-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo-cluster.yaml` 的
  `us-yzc-compose-team` 的 `links.changes` 含 `yizuo-cluster-compose-team-evidence`，
  且 status 仍为 ready（不手改 verified）