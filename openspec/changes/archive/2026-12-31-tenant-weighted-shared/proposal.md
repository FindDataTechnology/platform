---
lane: fix
stories:
  - us-wxr-tenant-weighted-shared
---

# Change: tenant-weighted-shared

## Why

共享租户配额账本（`tenant-quota-shared`）的跨租户派发只是严格 FIFO（退让更早且可准入的等待者），
策略里的 `weight` 在共享模式下不生效：多副本部署时高权重租户拿不到按权重放大的准入机会，
与单机 `TenantFairQueue` 的 SWRR 公平语义不一致。

本 change 在共享账本的准入仲裁中引入持久化的平滑加权轮转（SWRR）：只有同时满足「有队首等待者且
自身配额未满」的租户才参与仲裁，胜者按权重获得准入机会；权重缺省 1 退化为公平轮转；调度状态存在
账本 `scheduler` 表（与所有副本共享），仅在实际准入时推进一步。

## What Changes

- `agent-runner/tenant-quota-ledger.mjs`：
  - 新增表 `agent_runner_tenant_scheduler_weights(tenant PK, current_weight BIGINT, updated_at BIGINT)`（`TENANT_QUOTA_LEDGER_TABLES.scheduler`），`ensureSchema` 建表；
  - `tryAdmitWaiter` 重写跨租户仲裁：仅租户等待队首可准入；若当前租户配额已满返回 `tenant_quota`（既有语义）；否则取所有「有等待队首且活跃槽位（未过期）< max_concurrent」的可准入租户，在全局事务锁 `pg_advisory_xact_lock(hashtext('agent_runner_tenant_sched:'||schema))` 下计算 SWRR（`current_weight + weight` 最大者胜，平手按 waiter_id 小者优先）：
    - 胜者不是调用方租户 → 返回 `{ admitted: false, reason: "queued", scope: "weighted", winnerTenant }`，**不推进**调度权重；
    - 胜者是调用方租户 → 持久化所有可准入租户的新权重（胜者减总权重）并插入槽位、标记 waiter admitted；
  - 配额已满的租户不参与仲裁、不阻塞其他租户（保持无队头阻塞）。
- `agent-runner/test/tenant-weighted-shared.test.mjs`（新增，真实 PG 隔离 schema）：用 `enqueue/tryAdmitWaiter/release` 直接驱动多轮竞争，验证权重序列与更新生效。
- `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-tenant-weighted-shared.A1/.A2`。

## 判据口径（2026-12-31 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-weighted-shared --scenario A1` → `pass`：weight 3:1 两租户 12 轮竞争，SWRR 胜出计数恰为 9:3（前 4 轮 3:1），非 FIFO 1:1。
- A2：`... --scenario A2` → `pass`：缺省 weight=1 八轮 4:4 公平轮转；将 tenant-y 权重更新为 3 后八轮计数 2:6（1:3 加权）生效。
- 回归：`node --test agent-runner/test/tenant-quota-shared.test.mjs agent-runner/test/tenant-slot-reclaim.test.mjs agent-runner/test/tenant-queue-wakeup.test.mjs agent-runner/test/tenant-fairness.test.mjs` → 22/22 pass。

## 已知遗留

- 权重仲裁只在「多个租户同时可准入」时改变谁先拿到准入；账本不建模全局并发容量（由各 runner 本地 capacity 约束），因此权重比例体现在竞争时的准入次序而不是总并发上限。
- 非胜者租户依赖自身下一次轮询/NOTIFY 唤醒才发现自己成为胜者（最大延迟受轮询上界 1s 约束）。
- SWRR 持久化状态按 schema 全局共享；若某租户长期无请求，其 `current_weight` 残留值可能让它在回归时获得一次额外优先（SWRR 正常特性，无饥饿）。

## Non-goals

- 不改 facet 内核；不改蓝图故事状态。
