# tenant-quota-shared Specification

## Purpose

把 `us-wxr-tenant-fairness` 的进程内租户配额提升为跨 runner 副本共享的 PostgreSQL 租户配额账本，并给排队请求独立超时；未配置共享账本时保持进程内默认行为。

## ADDED Requirements

### Requirement: 多 runner 副本共享租户配额账本且不超发

配置 `AGENT_RUNNER_TENANT_QUOTA_PG_URL` 时，多个 runner 副本 SHALL 共用同一 PostgreSQL schema 的租户配额账本（`policies` / `slots` / `waiters` 三表）：准入 SHALL 在租户级事务锁内统计并原子占用槽位，租户配额 `max_concurrent` MUST NOT 被跨副本合计突破；配额满时请求 SHALL 进入全局 FIFO 等待队列（配额已满租户 MUST NOT 阻塞其他租户的队头），槽位释放后按 FIFO 让最先可准入者获槽并归还；未配置该 URL 时 MUST 保持原进程内默认行为。

#### Scenario: A1 两副本共享配额：不超发、释放后公平获槽并归还

- **GIVEN** 两个 `ChildManager` 副本接入同一 PG schema，租户配额 `max_concurrent=2`
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-quota-shared --scenario A1`
- **THEN** 退出 0：两副本各占 1 槽后第三/第四请求排队不超发；释放 1 槽后按 FIFO 获槽；停止后租约归还（slot 行删除、无泄漏）

### Requirement: 排队请求独立超时并以 TENANT_QUEUE_TIMEOUT 结构化拒绝

排队请求 SHALL 支持独立超时（entry metadata `tenant_queue_timeout_ms` / `tenant_quota.queue_timeout_ms` 优先，`AGENT_RUNNER_TENANT_QUEUE_TIMEOUT_MS` 兜底，0 表示关闭）：超过超时仍未获槽 MUST 以结构化原因 `TENANT_QUEUE_TIMEOUT` 拒绝并发出 `tenant_queue_timeout` 事件，账本 waiter MUST 终态 `timed_out`，本地队列 MUST NOT 残留该等待者或在其后释放时被放行。

#### Scenario: A2 超时拒绝且无残留等待者

- **GIVEN** 排队请求的 `tenant_queue_timeout_ms=160` 且配额未释放
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-quota-shared --scenario A2`
- **THEN** 退出 0：以 `TENANT_QUEUE_TIMEOUT` 拒绝并记录 `tenant_queue_timeout` 事件；PG waiter 终态 `timed_out`；本地 `waiting=0` 且后续释放不放行该请求
