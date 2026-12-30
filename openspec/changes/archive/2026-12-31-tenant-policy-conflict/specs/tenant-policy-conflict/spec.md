# tenant-policy-conflict Specification

## Purpose

共享租户配额账本对不一致的租户策略声明显式报冲突并保持原策略，不再后写覆盖；冲突在账本与事件中可见。

## ADDED Requirements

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
