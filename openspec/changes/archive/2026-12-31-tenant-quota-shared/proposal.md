---
lane: fix
stories:
  - us-wxr-tenant-quota-shared
---

# Change: tenant-quota-shared

## Why

`tenant-fair-queue`（us-wxr-tenant-fairness）的配额与队列是单 runner 进程内状态：多副本部署时
每个副本各自按配额放行，合计实际并发可达副本数×配额；排队请求也没有独立超时，会无限等待。

Tide sprint `sprint-1798655539696` pkt-001 已按故事 `us-wxr-tenant-quota-shared` 落地：
PostgreSQL 共享租户配额账本（跨副本原子准入、全局 FIFO）与排队独立超时。本 change 补齐 openspec
规格与场景声明并归档，闭合蓝图 story → change 链路。

## What Changes

- `agent-runner/tenant-quota-ledger.mjs`（新增）：PostgreSQL 共享租户配额账本。
  - `ensureSchema` 建 `policies` / `slots` / `waiters` 三表；
  - `declarePolicy` 幂等 upsert 租户 `max_concurrent` / `weight`；
  - `tryAcquireDirect` 在 `pg_advisory_xact_lock(hashtext('agent_runner_tenant_quota:' || tenant))` 事务内统计并原子插入 slot 行——两副本并发竞争不超发；
  - `acquire` 配额满时写 waiter 行并轮询 `tryAdmitWaiter`（仅放行租户等待队首且避让「更早且当前可准入」等待者，全局 FIFO、配额已满租户不队头阻塞其他租户）；超过 `timeoutMs` 原子标记 `timed_out` 并返回 `code=TENANT_QUEUE_TIMEOUT`；
  - `release` 幂等删除 slot 行归还配额；`snapshot/list` 供观测。
- `agent-runner/scheduler.js`：新增 `TENANT_QUEUE_TIMEOUT` 常量与 `tenantQueueTimeoutOf`（entry metadata `tenant_queue_timeout_ms` / `tenant_quota.queue_timeout_ms` 优先、config 兜底、0 关闭、非法值忽略）；`TenantFairQueue` 注入 `ledger` 时提交走共享账本准入（本地容量预留 + 释放归还 PG slot）、超时发 `tenant_queue_timeout` 事件并移出队列、`close()` 取消账本 waiter；未注入 ledger 保留原 SWRR 逻辑并同样支持 waiter 定时器超时拒绝。
- `agent-runner/manager.js` / `config.js` / `index.js`：`ChildManager` 支持 `tenantQuotaLedger`（或 `config.tenantQuotaLedger`），把 `ledger`、`tenantQueueTimeoutMs`、`fleetRunnerId`、`now` 传给队列；新配置 `AGENT_RUNNER_TENANT_QUOTA_PG_URL`、`AGENT_RUNNER_TENANT_QUOTA_PG_SCHEMA`（默认 public）、`AGENT_RUNNER_TENANT_QUEUE_TIMEOUT_MS`（0/未设为不超时）；未配置 PG URL 时保持进程内默认行为；配置时启动期 `ensureSchema`（失败即启动失败，不静默退回按副本配额），退出时 `pool.end()`。
- `agent-runner/test/tenant-quota-shared.test.mjs`（新增 6 用例：两副本共享账本配额不超发与 FIFO 公平获槽；超时 `TENANT_QUEUE_TIMEOUT` 拒绝 + `tenant_queue_timeout` 事件 + waiter 终态 `timed_out` + 无残留等待者；跨租户不被队头阻塞；6 并发原子性（2 准入/4 排队）；无 PG 时进程内超时；timeout 解析）。
- `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-tenant-quota-shared.A1/.A2`。

## 判据口径（2026-12-31 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-quota-shared --scenario A1` → `pass`（`max_concurrent=2`：两副本各占 1 槽后第三/第四请求排队不超发，释放后按 FIFO 获槽并归还）。
- A2：`... --scenario A2` → `pass`（`tenant_queue_timeout_ms=160` 超时以 `TENANT_QUEUE_TIMEOUT` 结构化拒绝并记事件，PG waiter `timed_out`、本地 `waiting=0`）。
- 全量：`node --test agent-runner/test/tenant-quota-shared.test.mjs` → 6/6；`node --test agent-runner/test/tenant-fairness.test.mjs` → 8/8。

## 已知遗留

- runner 被 kill/崩溃时其持有的 PG slot 行不会随进程消失，可能长期占用名额（需后续加心跳/TTL 回收）。
- 共享账本等待者固定 25ms 轮询（未用 LISTEN/NOTIFY）；跨租户派发为 FIFO 而非 SWRR 权重轮转；多副本对同一租户声明不同 `tenant_quota` 时 policies 表后写覆盖先写。

## Non-goals

- 不改 facet 内核账本；不改 `product-blueprints/wanxing-runtime.yaml` 故事状态。
