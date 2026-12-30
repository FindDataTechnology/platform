# Tasks: tenant-slot-reclaim

## 1. 实现（us-wxr-tenant-slot-reclaim）

- [x] 1.1 `agent-runner/tenant-quota-ledger.mjs`：`heartbeat_at` 列原地迁移与回填、准入写心跳、`renewSlot`/`lease.renew()`、`reclaimExpired`/`reclaimExpiredRowsLocked` 原子回收与 `tenant_slot_reclaimed` 事件/历史、`release` 幂等防误删、snapshot 过期视图与 `listReclaims`
- [x] 1.2 `agent-runner/scheduler.js` 订阅/转发 `tenant_slot_reclaimed` 事件；`config.js`/`index.js` 增 `AGENT_RUNNER_TENANT_SLOT_TTL_MS` / `AGENT_RUNNER_TENANT_SLOT_HEARTBEAT_MS`
- [x] 1.3 `agent-runner/test/tenant-slot-reclaim.test.mjs`（6 用例）+ `scripts/test-wanxing-runtime-stories.mjs` 增 A1/A2 探针

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test agent-runner/test/tenant-slot-reclaim.test.mjs` → tests 6 / pass 6 / fail 0（真实 PG 隔离 schema）
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-slot-reclaim --scenario A1` → `pass`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-slot-reclaim --scenario A2` → `pass`
- [x] 2.4 无 PG 环境（PGPORT=1）该测试显式 skip 并打印原因（tests 6 / pass 1 / skipped 5），不伪造通过
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs tenant-slot-reclaim` → `2 scenario declaration(s) valid`
- [x] 2.6 `openspec validate tenant-slot-reclaim --strict` → valid

## 3. 备注

- 实现来自 Tide sprint-1798660286197 pkt-005（提交 `8e4a136597`）；
- 遗留：无后台周期 sweep；未做多 pod kill 演练。
