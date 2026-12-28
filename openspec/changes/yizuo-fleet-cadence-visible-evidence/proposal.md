---
lane: fix
stories:
  - us-yz-fleet-cadence-visible
---

# yizuo 团队值守节奏与最近回合证据：us-yz-fleet-cadence-visible

## Stories

- `us-yz-fleet-cadence-visible` — 团队值守节奏与最近回合一眼可查：看到每个值守团队的下次触发时间与最近回合结果，以便「队在不在岗」有读数可看，不用等出了问题才发现它停了。

## Why

`product-blueprints/yizuo.yaml` 的 `us-yz-fleet-cadence-visible`（团队值守节奏与最近回合一眼可查）的
实现已在基线 `4bd46500a9f0b309579db11801b426c21bcf85ba` 落地（上一批 pkt-068）：

- `lib/fleet-cadence-view.js`：纯函数 `buildFleetCadenceView` 把每队岗位的读面（`memberView` +
  物化 cron 任务的 `nextRun` / `state`）折成团队级读数——`nextTriggerAt` /
  `nextTriggerAtMs` / `nextTriggerMemberId`（活跃团队取最早的下次触发；暂停团队、停用岗位、
  被暂停的物化任务答 `null`，不编造时间）、`lastRound`（`success` / `failed` / `running`，
  `interrupted` / `skipped` 如实保留；`running` 来自物化任务真实进入执行态而非缺行猜测）、
  `failureStreak` / `failing` / `lastFailureReason`（连续失败达到阈值
  `PLATFORM_FLEET_FAILING_STREAK`，默认 3，标红并给出最近一次失败原因）；
- `server/routes/fleets.js` + `server/routes/fleets-db.js`：`GET /api/fleets`、
  `GET /api/fleets/overview` 等团队列表读面为每队挂上 `cadence` 读数，并用
  `fleetFailureStreak` 把跨岗位的连续失败合成团队级 streak；
- 前端 `web/src/components/fleet/fleetCadence.ts`、`TeamsManagementView.tsx`、
  `TeamsOverviewBoard.tsx`、`web/src/pages/FleetsPage.tsx` 与五种语言的
  `fleets.cadenceView.*` 文案：列表卡 / 总览卡 / 管理表均渲染下次触发时间与最近回合结果，
  `cadence.failing === true` 时以 `border-destructive` 标红并展示失败原因；
- 可执行测试 `test/fleet-cadence-view.test.mjs`（7 条：A1、A2、A2 团队级连续失败 + 4 条单测，
  真实 express loopback + 真实 sqlite 团队库 + 真实 cron 物化）与场景探针
  `scripts/test-yizuo-stories.mjs` 的 `us-yz-fleet-cadence-visible.A1` / `.A2`
  （`node --test --test-name-pattern=^A1:` / `^A2:` 真跑上述测试文件）。

但蓝图侧 `us-yz-fleet-cadence-visible` 没有挂任何活跃/已归档载体 change，也没有
`acceptance.yaml` 场景声明，实时缺口扫描（`blueprintGapScan` 的 `storyGaps`）因此持续把该故事
列为无载体故事，story verdict 给出 `no_linked_change`、`evidence_missing: A1, A2`、
`scenarioCoverage.declared = 0`。本 change 只补故事证据载体、场景声明与蓝图双侧登记，
不重复实现业务逻辑、不改故事正文与 `status: draft`（不手改 verified），也不改历史归档。

## What Changes

1. 新增 `openspec/changes/yizuo-fleet-cadence-visible-evidence/acceptance.yaml`：
   以 `command-succeeds` 将 `us-yz-fleet-cadence-visible.A1` / `.A2` 两条场景绑定到既有场景探针
   `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-cadence-visible --scenario A1|A2`
   （期望 `pass`）。
2. 新增 `specs/yizuo-fleet-cadence-visible-evidence/spec.md` 规格增量，锁住 A1/A2 判据：
   团队列表每队显示下次触发时间与最近回合结果（成功/失败/进行中）；连续多个回合失败标红并
   给出最近一次失败原因、不显示为正常；声明与蓝图双侧登记。
3. 新增 `proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml`（本 change 载体）。
4. `product-blueprints/yizuo.yaml`：为 `us-yz-fleet-cadence-visible` 登记
   `links.changes: [yizuo-fleet-cadence-visible-evidence]`，version 8→9、updated 置
   2026-12-29、追加 history v9 说明；故事正文、acceptance 与 `status: draft` 保持不变。

## 判据口径

- `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-cadence-visible --scenario A1`
  → `pass us-yz-fleet-cadence-visible.A1`（exit 0）；
- `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-cadence-visible --scenario A2`
  → `pass us-yz-fleet-cadence-visible.A2`（exit 0）；
- `node --test test/fleet-cadence-view.test.mjs` → 7/7 通过；
- `node scripts/check-story-acceptance-decl.mjs yizuo-fleet-cadence-visible-evidence`
  → 2 scenario declaration(s) valid；
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`
  → strict 通过（version 9）；
- `openspec validate yizuo-fleet-cadence-visible-evidence --strict` → valid。

## 非目标与证据边界

- 不改 `lib/fleet-cadence-view.js`、`server/routes/fleets.js`、`server/routes/fleets-db.js`、
  前端组件与 `test/fleet-cadence-view.test.mjs`、`scripts/test-yizuo-stories.mjs` 既有实现与探针
  （上一批已落地并经本包复跑确认通过）。
- 不手改 blueprint 故事 `status` 为 verified；不改历史归档或台账。
- 验证覆盖 A1/A2 两条场景与团队列表读面（`/api/fleets`、`/api/fleets/overview`）；
  不覆盖前端浏览器端到端渲染（在测试中以源码断言 failing 样式与文案锚点代替）。