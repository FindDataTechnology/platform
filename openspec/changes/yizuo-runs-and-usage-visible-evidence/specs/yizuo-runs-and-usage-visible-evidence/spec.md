# yizuo-runs-and-usage-visible-evidence Specification

## Purpose

锁定 yizuo 蓝图 `us-yz-runs-and-usage-visible`（工作面与运行记录可查，用量可结算）两条验收场景的
证据口径：已值守并产生回合的团队，`GET /api/fleets/:id/run-records` 在一处返回按时间顺序可查的
cells、turns 与 usage，且按角色可结算（A1）；尚无任何回合的 workspace 返回显式空态而不是伪造的
统计数字（A2）。证据以真实 express 路由 + 真实 SQLite fleet DB + 真实 turn-claim store 的
`test/fleet-run-records.test.mjs` 与 `scripts/test-yizuo-stories.mjs` 的 A1/A2 场景探针为准，
并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: us-yz-runs-and-usage-visible 的验收以真实运行记录路由与真实回合/claim 数据为证据源

yizuo 蓝图的 `us-yz-runs-and-usage-visible` SHALL 以 `GET /api/fleets/:id/run-records`
（真实 express loopback 路由 + 真实 `member_turn_events` 落库 + 真实 `turn_claims` 认领）为证据
对象；判据 MUST 是可执行断言：响应未同时给出按时间顺序的 cells、turns 与 usage，按角色用量与
总计对不上，缺报 usage 或未定价成本被伪造成 0，或无回合 workspace 未返回显式空态时，MUST 具名
报红。

#### Scenario: 运行记录含 cells、turns、usage 且时间有序、按角色可结算

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-runs-and-usage-visible --scenario A1`
- **THEN** 退出 0：`GET /api/fleets/f_records/run-records` 返回 200 且 `empty: false`、
  `reason: null`、`cellsSource: "turn_claims"`、`unattributedTurns: 1`；`turns` 按 `startedAt`
  升序为 `turn_1, turn_2, turn_3, turn_4`（乱序写入仍按时间排序），`turns[3].cell === null`
  （未认领回合不猜归属），`turns[2].cost === null`（未定价保持 null）、`turns[3].usage === null`
  （缺报 usage 保持 null）；`cells` 按首回合时间升序为 `[CELL_A, CELL_B]`，各自 turns/usage/cost
  正确；`usage.timeline` 与 `turns` 同序且逐项含 `at`；`usage.byRole` 两岗（上游岗/下游岗）的
  input/output 合计与 `usage.totals` 相等，`totals.settlement.complete === false`（存在缺报与
  未计价回合）；纯函数 builder 守卫覆盖「全量计量+定价 → complete: true」「claim store 不可用 →
  cellsSource: "unavailable"、不猜 cell」「非 cell 地址的 claim 不计入 cell」。

#### Scenario: 空 workspace 显示空态，不伪造统计数字

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-runs-and-usage-visible --scenario A2`
- **THEN** 退出 0：无任何回合的 `f_empty` 调 `GET /api/fleets/f_empty/run-records` 返回 200 且
  `empty: true`、`reason: "no_turns"`、`cells: []`、`turns: []`、`usage: null`；响应里不存在
  `totals` / `costUsd` / `pricedTurns` 等伪造统计字段；既有 `spendProjection` 的
  `allTime.costUsd === null` 与之口径一致。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-runs-and-usage-visible-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的
  `us-yz-runs-and-usage-visible` 的 `links.changes` 含
  `yizuo-runs-and-usage-visible-evidence`，且 status 仍为 ready（不手改 verified）。