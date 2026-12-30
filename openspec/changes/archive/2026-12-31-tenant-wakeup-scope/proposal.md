---
lane: fix
stories:
  - us-wxr-tenant-wakeup-scope
---

# Change: tenant-wakeup-scope

## Why

v7 pkt-003（`tenant-queue-wakeup`）的已知遗留：唤醒按 schema 广播，A 租户的释放会唤醒同进程所有租户的等待者；`maxPollIntervalMs` 没有环境入口，运维无法为「NOTIFY 长连接被代理丢弃」的场景调整最坏获槽延迟。本 change 把唤醒收窄到租户作用域、暴露轮询上限，并绑到故事 `us-wxr-tenant-wakeup-scope`。

## What Changes

- `agent-runner/tenant-quota-ledger.mjs`：`wakeResolvers` 由 `Set` 改为 `Map<tenant, Set<fn>>`；`signalWaiters(tenant)` 只唤醒该租户的本地等待者（`null` 才全唤醒，兼容旧发送方）；新增每租户通知 epoch（`noticeEpochFor`/`broadcastNoticeEpoch`），等待循环「在途重检」改比本租户 epoch；`handleNotification` 解析 `payload.tenant`，无 tenant→广播并 bump epoch，有 tenant 但本进程无该租户等待者→计 `wakeupsSkippedOtherTenant` 并直接返回（不 bump epoch）；`waitForTimerOrWake(ms, signal, tenant)` 按租户注册/清理。
- `agent-runner/config.js` / `agent-runner/index.js`：新增 `tenantQueueMaxPollMs`（`AGENT_RUNNER_TENANT_QUEUE_MAX_POLL_MS`，>0 才生效），构造账本时作为 `maxPollIntervalMs` 传入，启动日志打印 `max_poll_ms`。
- `agent-runner/test/tenant-slot-sweep-and-scope.test.mjs`：A2（租户作用域唤醒，以 pool 级 waiter 探针计数为证）、A5（env 上限进入账本 `stats().maxPollIntervalMs`）。

## 判据口径（2026-12-31 实测）

- `node --test agent-runner/test/tenant-slot-sweep-and-scope.test.mjs` → 6/6 pass
- `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-wakeup-scope --scenario A1` → `pass`
- `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-wakeup-scope --scenario A2` → `pass`
- `node --test agent-runner/test/tenant-queue-wakeup.test.mjs` → pass（旧 A1/A2 语义未回退）
