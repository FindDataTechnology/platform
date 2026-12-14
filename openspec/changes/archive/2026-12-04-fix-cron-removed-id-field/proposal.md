# Proposal

## Why

`cron_removed` 的**字段名在生产者、类型声明、消费者三处不一致**，受害的是三端共享的那一个 store。

- 消费：`packages/core/src/store/cron-store.ts:52` 用 `j.id !== m.id` 过滤。web/miniapp/app 都 `import { useCronStore }`（`web/src/hooks/useWebSocket.ts:41` 把每条 WS 消息喂给 `applyCron`），同一份 reducers。
- 类型：`packages/core/src/types/ws.ts:185` 声明 `{ type: "cron_removed"; id: string }`。
- 生产者有两个，且**各发一个字段名**：
  - `server/ws.js:1140`（`cron_remove` 动作的直接回执）：`{ type: "cron_removed", jobId: data.jobId, success }` —— 发 `jobId`。
  - `cron.js:1132`（`removeJob` 的广播，走 `engine.broadcastEvent` → `ctx.broadcast` 扇出全体连接）：`{ type: "cron_removed", id }` —— 发 `id`。

真实现象（**已核过前提，不夸大**）：store 读 `m.id`，所以 ws.js 那条回执里的 `jobId` 恒被当成 `undefined`，`filter(j => j.id !== undefined)` 保留全部行——这条回执对「删行」**完全是空操作**。今天删行之所以看起来还会消失，只是因为 `removeJob` 在返回前先广播了另一条 `{id}`，被 store 正确消费。换句话说，删行的正确性**悬在一条与动作回执字段名相反的重复事件上**：两条事件字段名相反、类型只认其中一条、只要任一侧改名或顺序变化，行就留在列表里。这就是「三端同源 store 全中招」的结构：修一处 store 不可能，必须让**生产者、类型、消费者全部落在同一个字段**。

动作回执族（`cron_paused`/`cron_resumed`/`cron_run_started`）本就用 `jobId`，故统一到 `jobId`。

## What Changes

- 类型 `packages/core/src/types/ws.ts:185`：`cron_removed` 改为 `{ jobId: string }`。
- 消费者 `packages/core/src/store/cron-store.ts:52`：过滤改 `j.id !== m.jobId`。
- 生产者 `cron.js:1132`：广播改 `{ type: "cron_removed", jobId: id }`。
- `server/ws.js:1140` 已是 `jobId`，不改。
- 补一条单测（`scripts/test-cron-removed-field.mjs`）：向共享 store 发一条携带 `jobId` 的 `cron_removed`，被删行必须消失、其余保留。修复前该用例红（行仍在），修复后绿。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。这是把既有 `cron-module`/`scheduled-tasks-ui` 事件契约的字段对齐，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `packages/core/src/types/ws.ts`、`packages/core/src/store/cron-store.ts`、`cron.js`。
- 三端（web/miniapp/app）共享 `useCronStore`，一处 store 修复三端同源生效。
- 不触及其它 `cron_*` 事件（`cron_fired`/`cron_completed` 仍用 `id` 表示任务，各自契约不变）。

**Non-goals**：不改 `cron_remove` 的 REST/舰队删除路径（它们只走 `removeJob` 广播，字段随之统一）；不改 `success` 语义；不改 `chat-store` 的忽略名单。
