---
stories: [us-tide-pull-plan-liveness]
---

## Stories

- us-tide-pull-plan-liveness

# Proposal: tide-pull-plan-liveness — 槽位同步 fail-closed、独立补槽与 pull-plan 规划热路径止损

## Why（2026-12-20 巡检 #41/#42 实测）

- 巡检 #39/#40 夹具污染生产 PG 反复复发，定位到三层机制缺陷：
  1. `scripts/tide-slot-worker.mjs` 复用 lane worktree 时旧同步是 fail-open：stash/merge 冲突只告警仍启动 lane，
     旧树里的旧测试没有 PG 隔离，直接写生产库；
  2. `scripts/tide-drive.mjs` 在 PULL 模式下仍直接 `spawnLane`（`pushPlanned` 过滤语义用反），绕过槽位同步与
     槽位补位，形成双派发；
  3. `scripts/tide-launch.sh` 只在外层拍首 `slot_up`，一拍内多个 drive 段各可跑满 420s，worker 退出后长时间不补槽。
- 巡检 #41 修复后，#42 又实测主 `drive --limit 20` 长期在写 `pull-plan` 前超时（420s cap），18 槽位空转：
  - `task_events` 仅 `(task_id,id)` btree 且默认 collation 下 `LIKE 'bl-<changeId>--%'` 用不上索引，
    `forced_redo` 与 `latest block` 两处逐 change 查询各自全表扫 196MB `task_events`（单条 5–23s × 90+ change）；
  - `RESERVED` 预算分支在 PULL 模式下仍逐 merge change spawn `tide admit`（50+ 次/拍，单次 12–23s），
    而 PULL 计划本身发布 `planned + capacityDeferred` 全量，RESERVED 不改变计划内容。

## What Changes

1. `scripts/tide-slot-worker.mjs`：起 lane 前 fetch+合并 `origin/main`；脏树先 `stash push -u`，merge 冲突把旧 HEAD
   存 `tide-quarantine/<slug>-<ts>` 后 `reset --hard origin/main`，pop 冲突保留 stash 并以干净新码运行；
   MERGE_HEAD/陈旧 index.lock 先自愈；仍失败则整树隔离到 `/tmp/zombie-wt-*` 并以 origin/main 重建，绝不跑旧码。
2. `scripts/tide-slot-supervisor.sh` + `scripts/tide-launch.sh`：新增 10s 独立补槽守护（单实例 pidfile
   `~/.facet/dispatch/slot-supervisor.pid`），按 `TIDE_SLOT_TARGET` 精确补足 `tide-slot-worker.mjs`；
   launcher 启动/重启时接管旧 supervisor。
3. `scripts/tide-drive.mjs`：`pushPlannedOf(strategy, planned)` 修正 pull/hybrid/push 过滤，PULL 下不再直接 spawn lane；
   规划前一次性预算 `forcedRedoTaskIds` 与 `lastBlockAtByChange`，禁止逐 change 对 `task_events` 做 LIKE 全表扫；
   `dispatchStrategy.name === "pull" || "manual"` 时跳过 `RESERVED` 的逐 change `tide admit` 扫描。
4. `scripts/lib/pull-plan.mjs`：`PULL_PLAN_TTL_MS` 120s → 30min，覆盖最坏一拍 4×420s。
5. 回归测试：`test/tide-drive-plan-liveness.test.mjs`、`test/tide-dispatch-strategy-filter.test.mjs`、
   `scripts/lib/pull-plan.test.mjs`、`test/tide-pg-temp-isolation.test.mjs` 与 `scripts/test-tide-drive.mjs`。

## 判据

`openspec validate tide-pull-plan-liveness --strict` 通过；上述回归测试全绿；`test-tide-drive.mjs` 50/50 绿。
紧急止损已按用户授权的特殊流程先行落地（commit fe16b20174/169e9960b1/267f162fdd/10b0604993/69ef4eed3a/7780832497/7271bc752a/3f3a816f6e/6cf641bbfd），本 change 为流程补票与回归钉住。