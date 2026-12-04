# Tasks

## 1. 写 lane_id

- [x] 1.1 `server/cron-runner.js` 结算缝：用已算出的 landed model 调 `ctx.llmLaneForModel(model)`，把 `laneId` 放进回合 `detail`（`meteringOf` 现读 `outcome.detail.laneId`）。验证：串行链回合的 `lane_id` 非空。
- [x] 1.2 `server/worker-slots.js` 结算缝：同法写入 `detail.laneId`（用 `landedModel`）。验证：worker 回合 `lane_id` 非空。
- [x] 1.3 三种 carrier（cell/worker/remote）口径一致；未知模型时为 NULL（不猜）。验证：真机近 7 天 `lane_id` 非空率从 0 升到覆盖有模型的回合。

## 2. 补 worker 时相

- [x] 2.1 `server/worker-slots.js` 的 `withLane.metering` 增加 `queueWaitMs: _queueWaitMs(task, startedAt)`（复用/导出既有 helper）。验证：worker 回合 `queue_wait_ms` 非空。
- [x] 2.2 增加 `ttftMs`：由 `out.firstAssistantAt - startedAt` 计算，非有限则 NULL。验证：有首 token 的 worker 回合 `ttft_ms` 非空。
- [x] 2.3 与主链（`cron-runner.js:1831`）同口径。

## 3. 验收

- [x] 3.1 单测：断言 `lane_id`、`queueWaitMs`、`ttftMs` 在两条结算缝被写入（红绿对照：修前 NULL）。
- [x] 3.2 真机：部署后近 24h 的 `member_turn_events` 中 worker 回合 `lane_id` 非空率、`queue_wait_ms`/`ttft_ms` 空率显著下降；附计数证据（修前 worker 2872/2878 空、lane_id 全 NULL）。
