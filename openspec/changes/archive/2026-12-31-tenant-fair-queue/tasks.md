# Tasks: tenant-fair-queue

## 1. 实现（us-wxr-tenant-fairness）

- [x] 1.1 `agent-runner/scheduler.js`：`tenantOfEntry` / `tenantPolicyOf`（`metadata.tenant` → `deployer_email` → `default`；`metadata.tenant_quota` 的 `max_concurrent`/`weight` 解析，非法声明结构化返回）与 `TenantFairQueue`（全局容量 + 租户配额准入、租户 FIFO 排队、`tenant_quota_exceeded` 事件、槽位释放后 SWRR 派发、`close()` 以 `TENANT_QUEUE_CLOSED` 拒绝、`snapshot()` 结构化状态）
- [x] 1.2 `agent-runner/manager.js`：`ChildManager.acquire()` 的槽位准入改走 `TenantFairQueue`；非法 `tenant_quota` 声明以 `TENANT_QUOTA_INVALID` 拒绝并记事件；未声明配额保持旧行为（无限配额）
- [x] 1.3 `agent-runner/test/tenant-fairness.test.mjs`（8 用例，含 A1/A2）
- [x] 1.4 `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-tenant-fairness.A1` / `.A2` 场景入口；`acceptance.yaml` 登记两条 `command-succeeds`

## 2. 验证（2026-12-31 本 worktree 实测）

- [x] 2.1 `node --test agent-runner/test/tenant-fairness.test.mjs` → tests 8 / pass 8 / fail 0
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-fairness --scenario A1` → `pass us-wxr-tenant-fairness.A1`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-fairness --scenario A2` → `pass us-wxr-tenant-fairness.A2`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs tenant-fair-queue` → `2 scenario declaration(s) valid`
- [x] 2.5 `openspec validate tenant-fair-queue --strict` → valid

## 3. 备注

- [x] 3.1 实现来自 Tide sprint-1798605728980 pkt-016（提交 `c1e0df1b3e`，rel-003 落地 `4740c9dd`）；本 change 补 openspec 文档与场景入口并归档
- 3.2 遗留（后续单独立项，未纳入本 change）：配额/队列为单 runner 进程内状态不跨副本；排队无独立超时；多部署声明冲突仅 warn
