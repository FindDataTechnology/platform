# Proposal

## Why

`TASK_WORKER_MAX` 是部署级常量（`server/worker-slots.js:25-26`），同一 pod 内所有 cell 共享。aloadtree 的 cell 有 96 个活跃 cron、49 个不同 persona，稳态每 5 分钟约 3 个 persona 到点，正好卡在 cap=4 边界。每来一个新 persona 就 `retireIdleWorker` 踢掉一个空闲 worker 再冷启（`worker-slots.js:741-780`）。每次冷启 ≈12s（profile 合成 1.4s + dsh 握手 10.7s + 重写 724 工具 overlay）。30 分钟 12 次 spawn / 10 次 retire，其中 6 次「刚 spawn 就被踢（unused 0s）」。后果：TTFT 从 2s 抬到 4.66s，纯浪费。

**关键约束**：cap 是部署级，本 pod 跑 4 个 cell、内存 4.5GB/7Gi。全局调到 8 会 OOM（4×8 worker × ~440MB）。

## What Changes

- `readCap()` 优先读 `CELL_TASK_WORKER_MAX`（cell 进程内 env），回退到部署级 `TASK_WORKER_MAX`。
- Gateway spawner 在 `cellWorkerMaxFor` 返回数字时注入 `CELL_TASK_WORER_MAX` 到 cell env。
- 部署侧通过 `TASK_WORKER_MAX_BY_CELL`（JSON map of email→max）配置哪些 cell 拿到覆盖。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。纯部署参数覆盖，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/worker-slots.js`（readCap 读 CELL_TASK_WORKER_MAX）
- `gateway/spawner.js`（cellWorkerMaxFor 配置 + cell env 注入）
- `gateway/index.js`（从 TASK_WORKER_MAX_BY_CELL env 解析 map）
- `scripts/test-worker-pool.mjs`（3 条测试）
- `fd-infra-deploy/all-services/prod/platform.yaml`（TASK_WORKER_MAX_BY_CELL env + memory limit 7Gi→10Gi）
- `fd-infra-deploy` compute-quota limits.memory 56Gi→60Gi

**Non-goals**：不改 cap 的核心派发/退休逻辑；不改 worker reap 行为；不给所有 cell 都提 cap。