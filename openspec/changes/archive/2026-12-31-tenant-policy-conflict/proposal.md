---
lane: fix
stories:
  - us-wxr-tenant-policy-conflict
---

# Change: tenant-policy-conflict

## Why

共享租户配额账本（`tenant-quota-shared`）的 `declarePolicy` 是幂等 upsert：滚动发布或多副本场景下，
副本 B 对同一租户声明了与账本不同的 `max_concurrent` / `weight` 时会直接覆盖，租户配额静默漂移，
运维看不到任何冲突信号。

本 change 为共享账本增加策略冲突检测：不一致声明返回结构化 `POLICY_CONFLICT` 且保持原策略不被覆盖，
冲突写入账本表并在 snapshot 可查；调度器侧发 `tenant_policy_conflict` 事件。只有显式 `force: true`
才能更新已有策略。

## What Changes

- `agent-runner/tenant-quota-ledger.mjs`：
  - 新增导出 `TENANT_POLICY_CONFLICT = "POLICY_CONFLICT"`；
  - `TENANT_QUOTA_LEDGER_TABLES` 增加 `policyConflicts`（`agent_runner_tenant_policy_conflicts`）与 `scheduler`（`agent_runner_tenant_scheduler_weights`，见 tenant-weighted-shared）；`ensureSchema` 建表；
  - `declarePolicy(tenant, { maxConcurrent, weight = 1, force = false, runnerId = null })`：
    - 租户锁 + `SELECT ... FOR UPDATE` 内比对已有策略：不存在则插入；相同则幂等返回 `{ unchanged: true }`；
    - 不同且未 `force`：不改账本策略，事务提交后在 `policyConflicts` 表记录一条冲突（含 existing/requested/runnerId/at），抛错 `err.code = POLICY_CONFLICT`、`err.tenant/existing/requested/conflict`；
    - 不同且 `force: true`：更新并返回 `{ overridden: true, previous }`；
  - 新增 `listPolicyConflicts(tenant?)`（进程内最近 200 条）与 `snapshot()` 中 `policyConflicts`（DB 最近 50 条，按租户过滤）。
- `agent-runner/scheduler.js`：`TenantFairQueue.declare()` 同步共享账本时传 `runnerId`；捕获到 `POLICY_CONFLICT` 时发 `tenant_policy_conflict` 事件（payload: tenant/code/existing/requested）。
- `agent-runner/test/tenant-policy-conflict.test.mjs`（新增，A1/A2 用真实 PG 隔离 schema）。
- `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-tenant-policy-conflict.A1/.A2`。

## 判据口径（2026-12-31 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-policy-conflict --scenario A1` → `pass`：账本已有 `max_concurrent=2, weight=1`；另一连接池声明 `max_concurrent=4` 与仅改 `weight=3` 均抛 `POLICY_CONFLICT`（existing/requested 正确），账本策略保持 2/1，冲突记录 2 条；`force: true` 更新为 4/2 且 `previous` 为 2/1。
- A2：`... --scenario A2` → `pass`：相同声明 `unchanged: true` 且无冲突记录；`TenantFairQueue.declare` 冲突同步发出 `tenant_policy_conflict` 事件，snapshot 暴露冲突记录。

## 已知遗留

- 冲突事件只在调度器进程内回调触发；跨副本要看到需依赖账本 snapshot / conflicts 表（运维查询面待接）。
- `force` 目前只能通过账本 API 显式传入，尚未暴露到管理 CLI/HTTP 入口。

## Non-goals

- 不改 facet 内核账本；不改蓝图故事状态。
