# tenant-policy-conflict Specification

## Purpose
共享租户配额账本对不一致的租户策略声明显式报冲突并保持原策略，不再后写覆盖；冲突在账本与事件中可见。

## Requirements

### Requirement: 不一致的租户策略声明以 POLICY_CONFLICT 拒绝且不覆盖账本

账本对同一租户已有策略（`max_concurrent` / `weight`）时，另一个副本声明不同的 `max_concurrent` 或 `weight` MUST 被拒绝：错误 `code` 为 `POLICY_CONFLICT`，携带 `existing` 与 `requested`，账本原策略 MUST 保持不变，并记录一条冲突（含租户、existing、requested、runnerId、时间）；仅当调用方显式传 `force: true` 时才更新策略并返回 `overridden: true` 与 `previous`。

#### Scenario: A1 冲突拒绝且不覆盖账本，仅 force 覆盖才更新

- **GIVEN** 真实 PostgreSQL 共享账本中租户已有 `max_concurrent=2, weight=1`
- **WHEN** 另一连接池声明 `max_concurrent=4`（及仅改 `weight=3`），随后显式 `force: true` 声明 `max_concurrent=4, weight=2`
- **THEN** 两次无 force 声明分别以 `POLICY_CONFLICT` 拒绝（`existing`/`requested` 正确）且账本仍为 2/1；冲突记录 2 条（`listPolicyConflicts` 可见）；force 声明成功且返回 `previous` 2/1，账本更新为 4/2

### Requirement: 相同声明幂等成功，冲突在 snapshot 与调度器事件中可见

多个副本声明完全相同的租户策略 MUST 幂等成功（`unchanged: true`）且不记冲突；发生冲突时账本 snapshot MUST 包含冲突记录（`policyConflicts`），`TenantFairQueue` 同步冲突时 MUST 发出 `tenant_policy_conflict` 事件（payload 含 tenant/code/existing/requested）。

#### Scenario: A2 相同声明幂等、冲突可见于 snapshot 和事件

- **GIVEN** 共享账本中租户已有 `max_concurrent=2, weight=1`
- **WHEN** 另一副本声明相同策略；随后一个调度器队列声明不同策略 `max_concurrent=6`
- **THEN** 相同声明返回 `unchanged: true` 且无冲突记录；调度器发出 `tenant_policy_conflict` 事件（existing 2/1、requested 6/1）；账本策略保持 2/1；`snapshot(tenant).policyConflicts` 含该冲突

### Requirement: 租户配额策略有管理入口：快照、声明、冲突拒绝与 force 覆盖

运维 MUST 能用 `facet fleet tenant-quota`（连接串/schema 与 runner 一致）查看共享配额账本快照（租户策略、冲突、统计）并声明/覆盖租户策略；声明 MUST 幂等；冲突声明 MUST 以结构化 `POLICY_CONFLICT` 拒绝、退出码 3、且 MUST NOT 改写账本；`--force` MUST 覆盖并回报 previous 策略；缺 URL 或缺 `--max-concurrent` MUST 以用法错误退出 2。

#### Scenario: A1 快照/幂等/冲突退出 3/force 回报 previous

- **GIVEN** 一个可写的共享配额 schema
- **WHEN** 运行 A1 探针（`node scripts/test-wanxing-runtime-stories.mjs --story `us-wxr-tenant-policy-ops` --scenario A1`）
- **THEN** 退出 0：快照与幂等声明成功；冲突声明退出 3 且 stderr 为结构化 POLICY_CONFLICT（existing/requested/conflictId）；快照可见冲突且策略未变；`--force` 退出 0 并回报 previous；用法错误退出 2

### Requirement: 退出码在真实 CLI 进程边界上不丢失

`facet fleet tenant-quota` 的退出码 MUST 在真实进程（argv 解析 → 分发 → 退出）上原样成立：声明 0、冲突 3、缺 URL 的用法错误 2、`--force` 0；冲突的 `error.code` MUST 可机读。

#### Scenario: A2 真实进程退出码 0/3/2/0

- **GIVEN** 运维在真实终端执行 `facet fleet tenant-quota`
- **WHEN** 运行 A2 探针（`node scripts/test-wanxing-runtime-stories.mjs --story `us-wxr-tenant-policy-ops` --scenario A2`）
- **THEN** 退出 0：四次调用的进程退出码依次 0/3/2/0，冲突 `error.code=POLICY_CONFLICT`，覆盖后快照读到新配额
