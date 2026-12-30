# Tasks: tenant-quota-shared

## 1. 实现（us-wxr-tenant-quota-shared）

- [x] 1.1 `agent-runner/tenant-quota-ledger.mjs`：`ensureSchema`（policies/slots/waiters）、`declarePolicy`、`tryAcquireDirect`（`pg_advisory_xact_lock` 事务内原子准入）、`acquire`/`tryAdmitWaiter`（全局 FIFO、避让可准入更早等待者）、超时 `timed_out` + `TENANT_QUEUE_TIMEOUT`、`release` 幂等、`snapshot/list`
- [x] 1.2 `agent-runner/scheduler.js`：`TENANT_QUEUE_TIMEOUT` / `tenantQueueTimeoutOf`；`TenantFairQueue` 注入 `ledger` 走共享账本准入与超时拒绝，未注入保持进程内 SWRR 并支持 waiter 超时
- [x] 1.3 `agent-runner/manager.js` / `config.js` / `index.js`：ledger 注入与配置项 `AGENT_RUNNER_TENANT_QUOTA_PG_URL` / `_PG_SCHEMA` / `AGENT_RUNNER_TENANT_QUEUE_TIMEOUT_MS`；启动期 ensureSchema、退出 `pool.end()`
- [x] 1.4 `agent-runner/test/tenant-quota-shared.test.mjs`（6 用例）+ `scripts/test-wanxing-runtime-stories.mjs` 增 A1/A2 入口

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test agent-runner/test/tenant-quota-shared.test.mjs` → tests 6 / pass 6 / fail 0 / skipped 0（真跑本机 PostgreSQL 隔离 schema）
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-quota-shared --scenario A1` → `pass us-wxr-tenant-quota-shared.A1`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-quota-shared --scenario A2` → `pass us-wxr-tenant-quota-shared.A2`
- [x] 2.4 `node --test agent-runner/test/tenant-fairness.test.mjs` → 8/8；`node --test --test-concurrency=1 agent-runner/test/*.test.mjs` → 245 tests / 243 pass / 0 fail / 2 skipped
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs tenant-quota-shared` → `2 scenario declaration(s) valid`
- [x] 2.6 `openspec validate tenant-quota-shared --strict` → valid

## 3. 备注

- 实现来自 Tide sprint-1798655539696 pkt-001（提交 `695d649325`，集成分支 `2f7e135fd1`）；
- 遗留：崩溃 runner 的 slot 遗留需心跳/TTL 回收；账本轮询未用 LISTEN/NOTIFY；跨租户派发未实现权重轮转。
