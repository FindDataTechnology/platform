# Proposal

## Why

回合计量契约有两处列从未/极少写入，使成本归因与容量调优信号失真：

1. **`lane_id` 从未写过。** `agent-turn-metering` spec 要求 `lane_id`（v1 计费归因=模型车道 id）随回合事件落列。写入代码只取 `outcome?.detail?.laneId`（`server/fleet-events.js:380`），但全仓无生产者把 `laneId` 放进回合 `detail`：`server/cron-runner.js:1896` 只在熔断处现算 laneId、不写 detail；worker 路径也没有。真机该 cell **15,891/15,891** 行 `lane_id` 为 NULL（近 7 天 3,324/3,324，cell/worker/remote 三种 carrier 全空）。spec 声称的「唯一 v1 计费归因」实际不存在。
2. **worker 回合丢 `queue_wait_ms`/`ttft_ms`。** spec 要求每回合计量排队等待与首 token 时相，`task-engine.js` 注释称主链与 worker 槽共用同一入队时间戳。但 `server/worker-slots.js` 的 `withLane.metering` 只补了 `carrier/carrierInstance/provider`，没有 `queueWaitMs`，也未从 `collectTurn` 的 `firstAssistantAt` 算 `ttftMs`；主链在 `cron-runner.js:1831` 有 `queueWaitMs`。真机近 7 天 `carrier="worker"` 的 2,878 行里 `queue_wait_ms`/`ttft_ms` 各空 **2,872**（87% 回合盲），而 `carrier="cell"` 仅 8/418、58/418。

## What Changes

- **写 lane_id**：在两条结算缝（`cron-runner` 的 settled、`worker-slots.js` 的 settle）用已算出的 landed model 调 `ctx.llmLaneForModel`，写入 `detail.laneId`；`meteringOf` 保持现读法。
- **补 worker 时相**：`worker-slots.js` 的 `settle` 补 `queueWaitMs`（复用 `_queueWaitMs` helper）与 `ttftMs`（`out.firstAssistantAt - startedAt`，非有限则 NULL）。
- 两条缝一起改，避免 carrier 间口径不一致。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `agent-turn-metering` 的 lane_id 与时相要求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/fleet-events.js`（laneId 读取不变）、`server/cron-runner.js`、`server/worker-slots.js`。
- 影响人群：成本/用量按车道聚合、容量调优（queue_wait_max 信号）、上游质量排查。

**Non-goals**：不改计量表结构；不改结算金额。
