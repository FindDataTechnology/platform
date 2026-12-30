---
lane: fix
stories:
  - us-wxr-lease-semantics
---

# Change: execution-lease

## Why

`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-lease-semantics`（「执行租约语义，僵死可回收、重跑可识别」）在 `links.changes` 指向 `execution-lease`，但该 change 在 openspec 中不存在：agent-runner 的每次执行此前没有显式 `lease_id` + `attempt` 的租约语义——心跳停止的执行无法被识别/回收，同一投递重复到达可能被二次执行，rerun 与 resume 也无法区分。

Tide sprint `sprint-1798605728980` 的 pkt-017 已按故事验收落地实现与真跑探针（提交 `403004c1b8`，随后经 rel-003 落地 `4740c9dd`）。本 change 补齐 openspec 规格、任务与场景声明并归档，闭合蓝图 story → change 链路。

## What Changes

1. `agent-runner/execution-lease.mjs`（新增）：事件溯源执行租约表。`applyLeaseEvent` 单一纯 reducer；`acquire`/`heartbeat`/`checkpoint`/`settle`/`reclaim`/`deliver` 与 `rebuildLeaseTable(events)` 共用同一 reducer。`reclaim` 只回收 `status=serving` 且心跳严格超过 `timeoutMs`（默认 `DEFAULT_HEARTBEAT_TIMEOUT_MS=30000`）的租约：置 `expired`、`attempt=旧值+1`，可按 `runnerId` 限定范围且幂等（不重复递增），同 runner 其他租约不受影响。`deliver` 以 `lease_id#attempt` 为幂等键：顺序/并发重复投递不再次执行并返回既有终态（`completed`/`failed`/`cancelled`，过期 attempt 返回 `expired`）；回收后的新 attempt 在上一次有 checkpoint 时为 `resume`（投递 `resumeFrom`），否则为 `rerun`。
2. `agent-runner/manager.js`：`ChildManager` 构造时创建或注入执行租约表（`runnerId` 取 `config.fleetRunnerId`，超时取 `config.executionLeaseTimeoutMs`），租约交付走 `deliver` 幂等路径（重复 `lease_id+attempt` 去重并结算租约）。
3. `agent-runner/test/execution-lease.test.mjs`（10 用例：词表、A1×2、A2×4、rerun vs resume、A3 事件流重建、manager 接线去重）。
4. `scripts/test-wanxing-runtime-stories.mjs` 增加 `us-wxr-lease-semantics.A1` / `.A2` 场景入口；`acceptance.yaml` 登记两条 `command-succeeds` 声明。

## 判据口径（2026-12-31 本 worktree 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-lease-semantics --scenario A1` → `pass`（底层 `node --test --test-name-pattern "^A1" agent-runner/test/execution-lease.test.mjs` → `# pass 2 / # fail 0`：心跳停超时 → `expired` 且 `attempt+1`，其他租约不受影响；超时前有心跳保持 serving）。
- A2：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-lease-semantics --scenario A2` → `pass`（`# pass 4 / # fail 0`：同 `lease_id+attempt` 重复/并发投递不二次执行并返回既有终态，包括失败终态与过期 attempt 返回 expired）。
- 全量：`node --test agent-runner/test/execution-lease.test.mjs` → tests 10 / pass 10 / fail 0。

## 已知遗留（后续单独立项）

- 租约事件日志目前仅驻留进程内存，未持久化到磁盘或 facet 内核账本（跨进程恢复需调用方保存 `events()` 并在启动时 `rebuildLeaseTable`）。
- `ChildManager` 仅在调用方显式传入 `leaseId/attempt` 时启用租约交付；a2a 投递面尚未自动携带该字段，`reclaimExecutionLeases()` 需周期性调用。

## Non-goals

- 不拥有 facet 内核账本、flotilla 会话级 lease 绑定与子进程生命周期；
- 不改 `product-blueprints/wanxing-runtime.yaml`（故事 `status` 保持 `ready`，不手改 `verified`）。
