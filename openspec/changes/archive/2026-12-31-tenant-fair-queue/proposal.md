---
lane: fix
stories:
  - us-wxr-tenant-fairness
---

# Change: tenant-fair-queue

## Why

`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-tenant-fairness`（「每租户配额与加权队列，单租户饿不死别人」）在 `links.changes` 指向 `tenant-fair-queue`，但该 change 在 openspec 中不存在：`agent-runner` 的容量槽位（`maxChildren`）此前只有全局容量，没有按租户的配额与公平队列——一个租户打满槽位会饿死其他租户，也没有结构化的超配额原因。

Tide sprint `sprint-1798605728980` 的 pkt-016 已按故事验收落地实现与真跑探针（提交 `c1e0df1b3e`，随后经 rel-003 落地 `4740c9dd`）。本 change 补齐 openspec 规格、任务与场景声明并归档，闭合蓝图 story → change 链路。

## What Changes

1. `agent-runner/scheduler.js`：新增 `tenantOfEntry` / `tenantPolicyOf` / `TenantFairQueue` —— 部署声明 `metadata.tenant`（回退 `deployer_email`，再回退 `default`）与 `metadata.tenant_quota`（`max_concurrent` 正整数必填、`weight` 正整数默认 1；未声明保持无限配额+权重 1）解析；全局容量 + 租户配额准入；超配额请求进入租户 FIFO 队列并发出 `tenant_quota_exceeded` 结构化事件（tenant/quota/active/weight/reason/code/queued）；槽位释放后按平滑加权轮转（SWRR）派发，配额已满租户不累积 credit、不抢占其他租户；`close()` 以 `TENANT_QUEUE_CLOSED` 拒绝排队请求；`snapshot()` 暴露每租户 active/waiting/quota/weight 与结构化排队原因（`TENANT_QUOTA_EXCEEDED` / `TENANT_CAPACITY_QUEUED`）。
2. `agent-runner/manager.js`：`ChildManager.acquire()` 把容量槽位准入改走 `TenantFairQueue`，按租户配额/权重派发；非法 `tenant_quota` 声明以 `TENANT_QUOTA_INVALID` 结构化拒绝并记录事件。
3. `agent-runner/test/tenant-fairness.test.mjs`（8 用例：租户/配额声明解析、超配额排队+其他租户准入、不累积 credit+SWRR、配额满不阻塞其他租户、close 拒绝、A1、A2）。
4. `scripts/test-wanxing-runtime-stories.mjs` 增加 `us-wxr-tenant-fairness.A1` / `.A2` 场景入口；`acceptance.yaml` 登记两条 `command-succeeds` 声明。

## 判据口径（2026-12-31 本 worktree 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-fairness --scenario A1` → `pass`（底层 `node --test --test-name-pattern "^A1" agent-runner/test/tenant-fairness.test.mjs` → `# pass 1 / # fail 0`：租户 A 满配额时 A 的请求排队，B/C 正常获得槽位并完成）。
- A2：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-fairness --scenario A2` → `pass`（部署声明的 `tenant_quota` 被强制执行，非法声明以结构化原因 `TENANT_QUOTA_INVALID` 拒绝并记录事件）。
- 全量：`node --test agent-runner/test/tenant-fairness.test.mjs` → tests 8 / pass 8 / fail 0。

## 已知遗留（后续单独立项）

- 配额与队列为单 runner 进程内状态，不跨 runner 副本共享（多副本全局配额需提升到共享租约账本）。
- 同一租户多个部署声明不同 `tenant_quota` 时后声明覆盖前者并记一次 warn（校验建议前移到 compose/deploy gate）。
- 未声明 `tenant_quota` 的既有部署保持无限配额（兼容旧行为）；排队请求无独立超时。

## Non-goals

- 不负责上游租户计费/用量配额，不替代 Facade 的租户级限流；
- 不改 `product-blueprints/wanxing-runtime.yaml`（故事 `status` 保持 `ready`，不手改 `verified`）。
