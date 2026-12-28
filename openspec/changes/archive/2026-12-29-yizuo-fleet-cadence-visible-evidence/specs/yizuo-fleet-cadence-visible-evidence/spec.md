# yizuo-fleet-cadence-visible-evidence Specification

## Purpose

锁定 yizuo 蓝图 `us-yz-fleet-cadence-visible`（团队值守节奏与最近回合一眼可查）两条验收场景的
证据口径：查看团队列表时每队显示下次触发时间与最近回合的结果（成功/失败/进行中）（A1）；
某队连续多个回合失败时被明确标红并给出最近一次失败原因、不显示为正常（A2）。证据以
`server/routes/fleets.js` + `server/routes/fleets-db.js` + `lib/fleet-cadence-view.js` 的真实
HTTP 读面、真实 sqlite 团队存储、真实 cron 任务物化（`reconcileFleet`）与
`scripts/test-yizuo-stories.mjs` 的 A1/A2 场景探针（`test/fleet-cadence-view.test.mjs`）为准，
并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: us-yz-fleet-cadence-visible 的验收以真实团队列表读面与真实 cron 物化为证据源

yizuo 蓝图的 `us-yz-fleet-cadence-visible` SHALL 以 `GET /api/fleets`（及同源的
`GET /api/fleets/overview`）返回的团队行 `cadence` 读数为证据对象；判据 MUST 是可执行断言：
下次触发时间不是由模板 cadence 经真实 `reconcileFleet` 物化的值守任务 `nextRun` 得出、
最近回合结果未如实映射为成功/失败/进行中（其中进行中来自物化任务真实进入执行态，
不是缺行猜测），或连续多个回合失败后未标红（`failing !== true`）且未给出最近一次失败原因时，
MUST 具名报红。

#### Scenario: 团队列表每队显示下次触发时间与最近回合结果（成功/失败/进行中）

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-cadence-visible --scenario A1`
- **THEN** 退出 0：在隔离临时数据目录创建真实 sqlite 团队库与带模板 cadence 的岗位，
  `reconcileFleet` 物化出一条带真实 `nextRun` 的值守任务；`GET /api/fleets` 返回该团队行的
  `cadence.nextTriggerAt === job.nextRun`、`cadence.nextTriggerAtMs` 可被前端格式化、
  `cadence.nextTriggerMemberId === "m1"`，`/api/fleets/overview` 同源同值；最近回合先为
  `outcome: "success"`，`appendTurn` 追加失败回合后变为 `outcome: "failed"` 且带原始错误文本；
  物化任务经真实 work cell `begin(job.id)` 进入 working 后 `lastRound.outcome === "running"`
  且仍保留下次触发时间。

#### Scenario: 连续多个回合失败标红并给出最近一次失败原因，不显示为正常

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-cadence-visible --scenario A2`
- **THEN** 退出 0：在隔离临时数据目录为同一团队追加 3 条失败回合（最后一条 `errorKind:
  "model_upstream"`、`error` 含 `502`），`GET /api/fleets` 返回该团队
  `cadence.failing === true`、`failureStreak === 3`、`failingMemberId === "m1"`、
  `lastRound.outcome === "failed"`、`lastFailureKind === "model_upstream"`、`lastFailureReason`
  与 `lastFailureError` 非空且取最近一条失败回合的诊断（含「模型上游不可用」与 `502`），
  `statusCounts.failing === 1` 且 `statusCounts.on_duty === 0`（不显示为正常）；
  同时列表卡 / 总览卡 / 管理表源码均以 `cadence?.failing === true` 落到 `border-destructive`
  标红样式与失败原因文案。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-fleet-cadence-visible-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的
  `us-yz-fleet-cadence-visible` 的 `links.changes` 含 `yizuo-fleet-cadence-visible-evidence`，
  且 status 仍为 draft（不手改 verified）。