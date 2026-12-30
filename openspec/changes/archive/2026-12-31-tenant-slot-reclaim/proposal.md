---
lane: fix
stories:
  - us-wxr-tenant-slot-reclaim
---

# Change: tenant-slot-reclaim

## Why

共享租户配额账本（`tenant-quota-shared`）的槽位只在 `release()` 时删除：runner 被 kill/崩溃时其 slot 行
永久残留，租户配额被持续占满。Tide sprint `sprint-1798660286197` pkt-005 实现槽位心跳与 TTL 过期回收，
本 change 补齐 openspec 规格与场景声明并归档。

## What Changes

- `agent-runner/tenant-quota-ledger.mjs`：slots 表新增 `heartbeat_at`（`ensureSchema` 原地 `ALTER TABLE ... ADD COLUMN` 并用 `acquired_at` 回填）；准入写 `heartbeat_at=acquired_at`；新增 `renewSlot`/`lease.renew()`（仅未过期且归属匹配时续约，已过期槽位永不复活）；`reclaimExpired`/`reclaimExpiredRowsLocked` 原子回收过期槽位（`DELETE ... RETURNING`，返回被回收槽位/租户/持有者/过期时长），在下一次准入、waiter 轮询或显式 sweep 触发，记录结构化 `tenant_slot_reclaimed` 事件与进程内历史（最近 200 条），`release` 幂等且迟到旧 slotId 不误删新持有者槽位；`snapshot()` 报告 `slotTtlMs`、每槽 `heartbeatAt/expiresAt/expired`、`listReclaims()`。
- `agent-runner/scheduler.js`：注入账本时订阅账本事件并转发 `tenant_slot_reclaimed` 到自身 `onEvent`（至 ChildManager fleet events），`close()` 退订。
- `agent-runner/config.js` / `index.js`：新增 `AGENT_RUNNER_TENANT_SLOT_TTL_MS`（默认 60000ms，0 关闭回收）与 `AGENT_RUNNER_TENANT_SLOT_HEARTBEAT_MS`（默认 TTL/3），传入账本工厂并打印 `slot_ttl_ms` / `heartbeat_ms`。
- `agent-runner/test/tenant-slot-reclaim.test.mjs`（新增 6 用例）+ `scripts/test-wanxing-runtime-stories.mjs` 增 A1/A2 探针。

## 判据口径（2026-12-31 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-slot-reclaim --scenario A1` → `pass`：真实独立子进程拿槽后直接退出（不 release），短 TTL 到期后另一副本新请求经真实 PG 回收过期槽位并获槽，`tenant_slot_reclaimed` 事件/日志/账本历史/manager fleet 事件齐全；旧 slotId 迟到 release 不误删新槽位。
- A2：`... --scenario A2` → `pass`：存活副本心跳续约跨 >1 TTL 不被误回收；`release` 幂等且已释放/已回收槽位不二次放行。
- 回归：`node --test agent-runner/test/tenant-slot-reclaim.test.mjs` → 6/6；全量 agent-runner 回归（合并后）通过。

## 已知遗留

- 过期回收按需惰性触发（下次准入/轮询/显式 `reclaimExpired`），无后台周期 sweep；无新请求时过期行留在账本（snapshot `expired=true` 暴露）。
- 存活 runner 事件循环阻塞超过一个 TTL 时槽位可能被回收，存在瞬时超发窗口（可设 `AGENT_RUNNER_TENANT_SLOT_TTL_MS=0` 关闭或调大 TTL）。
- 未在真实多主机/多 pod runner 集群做 kill 故障注入。

## Non-goals

- 不改 facet 内核账本；不改蓝图。
