---
lane: fix
stories:
  - us-yz-runs-and-usage-visible
---

# yizuo 运行记录与用量结算读面：us-yz-runs-and-usage-visible

## Stories

- `us-yz-runs-and-usage-visible` — 工作面与运行记录可查，用量可结算：作为智能体团队负责人，希望团队的 cells、turns 与 usage 在一处可查，按角色记录可结算，以便「这支队干了什么、花了多少」有账可对，不靠翻日志。

## Why

`product-blueprints/yizuo.yaml` 的 `us-yz-runs-and-usage-visible`（A1/A2）在基线
`66aa4e32f1d191f5a7c95e0820b17c7277d39094` 上是 `status: ready` 且没有挂任何载体 change。
仓库里「运行记录」所需的数据源都在（`server/routes/fleets-db.js` 的 `member_turn_events`
回合流水、`lib/turn-claim.js` / `lib/turn-claim-store.js` 的 `cell:<hex>` claim 地址、
`fleet_members` 的岗位 title、`ctx.turnClaims.listByRun`），但读面是散开的：

- `GET /api/fleets/:id/turns`：最新优先、上限 100 条，不含 cells 与用量汇总；
- `GET /api/fleets/:id/runs` 与 `.../runs/:runId`：按 run 看回合与单轮成本，不含执行 cell；
- `GET /api/fleets/:id/usage`：按角色与周期结算，但不含回合时间线；
- 没有任何一条读面同时给出 cells、turns、usage，并按时间顺序可查；空 workspace 也没有
  一条「运行记录」读面来回答显式空态（console spend 块只是单块 absent，不是运行记录本身）。

本 change 补上这一条读面（纯投影 + 只读路由 + 执行时间线摘要面板）与 A1/A2 场景证据声明，
不改外部产品、不写线上数据、不手改蓝图故事正文与 `status: ready`（不手改 verified）。

## What Changes

1. 新增 `lib/fleet-run-records.js`（纯投影，不碰 DB）：`buildFleetRunRecords({ fleet, turns, claims, members, now, truncated })`
   返回一条按时间序的读面：
   - `turns`：按 `startedAt` 升序（并列按行 id / turnId 决胜），带 role、cell（来自 claim 的
     `cell:<hex>`；无 claim 或非 cell 地址保持 `cell:null` 并计入 `unattributedTurns`）、usage、cost；
   - `cells`：按 claim cell 分组、按首回合时间升序，带 turns/usage/cost 与样本量；
   - `usage`：`totals` + 时间序 `timeline` + 按角色（memberId/role）可结算 `byRole`；
     `settlement.complete` 仅在全部回合都有上报 usage 且已计价时为 true，缺报与未计价保持 null；
   - 空态显式：无回合即 `empty:true`、`reason:"no_turns"`、`cells:[]`、`turns:[]`、`usage:null`，
     不返回 0 token / $0.00 这类伪造统计。
2. `server/routes/fleets-db.js`：新增并导出 `listFleetTurnsChronological(fleetId, { limit })`
   （`ORDER BY started_at ASC, id ASC`），让运行记录按真实时间顺序读取，而不是现有
   `listFleetTurnEvents` 的最新优先。
3. `server/routes/fleets.js`：新增只读路由 `GET /api/fleets/:id/run-records`
   （`requireWorkspaceReader` 与既有读面同权；`limit` 默认 1000、上限 2000、超限
   `truncated:true`；逐 run 调用 `ctx.turnClaims.listByRun(runId)` 取 claim，claim store 不可读时
   `cellsSource:"unavailable"`、`cells:[]`、不猜）。
4. `web/src/api/fleets-api.ts` + `web/src/components/fleet/RunTimeline.tsx` + 五语言 locale：
   执行时间线顶部新增运行记录摘要面板——空 workspace 显示空态文案（`run-records-empty`），
   非空展示各 cell 的回合/tokens/未计价提示与按角色的 usage/cost（未计价、结算未完整显式标记），
   接口不可达时隐藏面板不伪造数据。
5. `test/fleet-run-records.test.mjs` + `scripts/test-yizuo-stories.mjs`：真实 express 路由 +
   真实 SQLite fleet DB + 真实 `createTurnClaimStore` 的 A1/A2 测试（另含 builder 纯函数守卫），
   并在 `scripts/test-yizuo-stories.mjs` 增加 `us-yz-runs-and-usage-visible.A1` / `.A2` 场景探针。
6. `acceptance.yaml` 以 `command-succeeds` 声明 2 条场景；`product-blueprints/yizuo.yaml` 为
   `us-yz-runs-and-usage-visible` 登记 `links.changes: [yizuo-runs-and-usage-visible-evidence]`
   并追加 history v11（version 10→11，status 保持 ready，不手改 verified）。

## 判据口径

- A1（运行记录含 cells/turns/usage 且可结算）：`GET /api/fleets/:id/run-records` 返回 200 且
  `empty:false`；`turns` 按 `startedAt` 非降序、`cells` 按首回合时间非降序、`usage.timeline`
  按 `at` 非降序；`turns[i].cell` 来自 claim 的 `cell:<hex>`（未认领为 null，
  `unattributedTurns=1`）；`cells` 与 `usage.byRole` 的合计逐项对齐 `usage.totals`；未定价回合
  `cost:null`、无 usage 回合 `usage:null`；`usage.byRole` 给出按岗位的 tokens 与 `costUsd`
  （未定价为 null）及 `settlement` 完整度。
- A2（空态不伪造）：空 workspace 的 `GET /api/fleets/:id/run-records` 返回 `empty:true`、
  `reason:"no_turns"`、`cells:[]`、`turns:[]`、`usage:null`，响应里没有 `totals` / `costUsd` /
  `pricedTurns` 等被伪造的统计字段。

## 非目标与证据边界

- 不在本仓重做计费/价格表；cost 只读回合落库时的 `pricing_at` 与四项估值（沿用
  add-turn-pricing / add-fleet-cost-read-face 口径），未定价不补 0。
- 不伪造生产线上会话；判据在真实本地 express + SQLite fleet DB + turn-claim store 上跑通
  真实路由与真实表。
- 不手改蓝图故事 `status` 为 verified；不改历史归档或台账；不重生成 RBAC 宿主路由清单
  （基线 `rbac-host-wire-gen --check` 已有其它并行路由漂移，本包不动生成物以避免冲突）。