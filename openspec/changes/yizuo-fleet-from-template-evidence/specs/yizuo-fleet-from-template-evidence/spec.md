# yizuo-fleet-from-template-evidence Specification

## Purpose

锁定 yizuo 蓝图 `us-yz-fleet-from-template`（智能体团队按模板实例化并值守）两条验收场景的
证据口径：带 fleet 模板段的 pack 经 `server/fleet-template.js` 单一解析器校验后被实例化，
团队按模板成员与编排成立并由负责人启动后进入值守（cron 节奏按模板 cadence）（A1）；模板
ref 树成环或 cron 不可解析时，预校验与实例化都被拒并指出具体边/具体 cron，零团队/岗位/
值守任务残留（A2）。证据以真实 express loopback 路由 + 真实已装包 + 真实 SQLite 团队库 +
真实 cron/任务 cell 的 `test/fleet-from-template-story.test.mjs` 与
`scripts/test-yizuo-stories.mjs` 的 A1/A2 场景探针为准，并完成 `acceptance.yaml` 声明与
蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: us-yz-fleet-from-template 的验收以真实实例化/启动路由与真实 cron 物化为证据源

yizuo 蓝图的 `us-yz-fleet-from-template` SHALL 以 `POST /api/fleets/from-template` 与
`POST /api/fleets/:id/start`（真实 express loopback 路由 + 真实 `installed_packs` +
真实 SQLite 团队库 + 真实 cron/任务 cell 物化）为证据对象；判据 MUST 是可执行断言：
实例化后的成员/ref 树/cadence/编排未按模板落库，或启动后值守任务未按模板 cadence 物化、
岗位未进入 `on_duty`；或成环/坏 cron 模板未被预校验与实例化同时拒收、未点名具体边/具体
cron、或在团队/岗位/任务表留下半支团队残留时，MUST 具名报红。

#### Scenario: 模板实例化后成员与编排成立并进入值守（cron 按模板 cadence）

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-from-template --scenario A1`
- **THEN** 退出 0：在隔离临时数据目录安装带 fleet 模板段（三名成员：`ceo` 根节点、`ops`/
  `market` 的 `parentRef: "ceo"`；`ceo`/`ops` 各带 cadence cron/tz/promptTemplate、`market`
  无 cadence；`orchestration.edges` 一条 `dispatch ceo→ops`）的 pack；真实
  `POST /api/fleets/from-template` 返回 201 且 `ok:true`、`fleet.state === "paused"`、
  `missing:[]`、`conflicts:[]`；`fleet_members` 三行按模板落库（ref、title、`parentId` 树、
  target 解析为 persona preset、cadence 字段原样且 `enabled:false`，被动岗 `cadence:null`），
  编排 `from`/`to` 由 ref 重写为成员 id；出生时两条值守任务已物化但 `paused:true`；真实
  `POST /api/fleets/:id/start` 返回 200 且 `fleet.state === "active"`，两个 cadence 岗位
  `cadence.enabled:true`、两条值守任务 `paused:false` 且 `cron`/`tz`/`prompt` 等于模板
  cadence（`nextRun` 为按该 cron+tz 计算的真实下一触发时刻）；`GET /api/fleets/:id` 返回
  `statusCounts.on_duty === 2`、`statusCounts.passive === 1`，两个值守岗位 `status: "on_duty"`
  且 `evidence.nextRunAt === job.nextRun`。

#### Scenario: ref 树成环或 cron 不可解析时拒收并指出边/cron，不成立半支团队

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-from-template --scenario A2`
- **THEN** 退出 0：对 `alpha.parentRef = "beta"` / `beta.parentRef = "alpha"` 的成环模板，
  `parseFleetTemplate` 返回 `ok:false`、`code:"handoff_cycle"`，错误点名具体边
  `member '(alpha|beta)' parentRef '(beta|alpha)' chain forms a cycle`；真实
  `POST /api/fleets/from-template` 返回 400，错误含 `cycle` 与同一条 `member ... parentRef ...`
  边，`fleets` 行数 0、`fleet_members` 行数 0、值守任务数不变；对第二个岗位 cadence 为
  `61 * * * *` 的坏 cron 模板，预校验返回 `ok:false` 且错误点名 `member 'beta'` 与
  `invalid cron expression: 61 * * * *`，真实 `POST /api/fleets/from-template` 返回 400
  且同样点名该岗位与该 cron，`fleets` 行数 0、`fleet_members` 行数 0、值守任务数不变。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-fleet-from-template-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的
  `us-yz-fleet-from-template` 的 `links.changes` 含 `yizuo-fleet-from-template-evidence`，
  且 status 仍为 ready（不手改 verified）。
