---
lane: fix
stories:
  - us-wxr-tenant-queue-wakeup
---

# Change: tenant-queue-wakeup

## Why

共享租户配额账本的排队等待者此前固定每 25ms 轮询一次账本：多副本/多等待者时放大 PostgreSQL 往返，
释放后的获槽延迟也依赖下一个轮询周期。Tide sprint `sprint-1798660286197` pkt-004 改为 PostgreSQL
LISTEN/NOTIFY 事件唤醒 + 指数退避轮询，本 change 补齐 openspec 规格与场景声明并归档。

## What Changes

- `agent-runner/tenant-quota-ledger.mjs`：
  - 按 schema 确定性短哈希派生 NOTIFY 通道名 `agent_runner_tq_<sha1(schema) 16 hex>`（≤63 字节，全副本一致）；
  - `release()` 删除槽位后 `pg_notify`（`kind=tenant_slot_released`，含 tenant/slotId）；等待者取消、过期槽位回收同样通知；
  - 等待者所在副本通过专用 LISTEN `pg.Client` 订阅通道，收到通知即唤醒本地等待者重查 `tryAdmitWaiter`；仅在有等待者时保持 LISTEN 连接，等待者清零即 UNLISTEN 并关闭，断线按 250ms→5s 退避重连；
  - 无事件时轮询按 25ms→1s 指数退避（`maxPollIntervalMs` 可注入），超时语义不变（到达 deadline 以 `TENANT_QUEUE_TIMEOUT` 拒绝并标 waiter `timed_out`，无残留 waiter）；
  - `stats()` 暴露 `polls/wakeups/notificationsSent/notificationsReceived/listenerErrors`。
- `agent-runner/index.js`：SIGTERM/SIGINT 收尾先 `await tenantQuotaLedger.close()` 释放 LISTEN 连接再 `tenantQuotaPool.end()`。
- `agent-runner/test/tenant-queue-wakeup.test.mjs`（新增 2 条真实 PG 用例）+ `scripts/test-wanxing-runtime-stories.mjs` 增 A1/A2 探针。

## 判据口径（2026-12-31 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-queue-wakeup --scenario A1` → `pass`：等待者退避后另一副本释放槽位 → 经 NOTIFY 唤醒获槽（`wakeups≥1`、`notificationsReceived≥1`，释放→获槽 5–31ms、释放后仅 1–2 次重查）；无 NOTIFY（带外删槽行）时退避轮询仍推进获槽，不永久卡住。
- A2：`... --scenario A2` → `pass`：无释放事件期间轮询指数退避（查询次数显著低于固定 25ms），超时准时 `TENANT_QUEUE_TIMEOUT` 且无残留 waiter；无 PG 环境显式 skip 并打印原因。
- 回归：`node --test agent-runner/test/tenant-queue-wakeup.test.mjs` → 2/2；全量 agent-runner 回归通过。

## 已知遗留

- LISTEN 连接仅在副本有等待者时存活，建连失败或通知丢失时靠指数退避轮询兜底，最坏获槽延迟约 1 个退避上限（默认 1s）。
- NOTIFY 为 release/cancel 事务提交后 fire-and-forget 发送，断线不补发（靠 250ms→5s 重连与轮询兜底）。
- 唤醒按 schema 通道广播，任一释放会唤醒该副本全部本地等待者重查（未按租户过滤）。
- `maxPollIntervalMs` 仅可注入，未暴露环境变量；未在真实跨主机/多 pod 集群测延迟。

## Non-goals

- 不改 facet 内核；不改蓝图。
