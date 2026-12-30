# tenant-slot-reclaim Specification

## Purpose

共享租户配额账本的槽位带归属与心跳，持有者崩溃后过期槽位被自动回收，存活副本不被误收，已回收槽位不二次放行。

## ADDED Requirements

### Requirement: 持槽副本崩溃后过期槽位被回收并结构化留证

共享账本槽位 MUST 记录 `heartbeat_at`；持有槽位的 runner 崩溃不再续约，槽位超过可配置 TTL（默认 60s，可注入缩短）后，另一副本的下一次准入/等待轮询/显式 sweep MUST 原子回收该槽位并让新请求获槽，租户配额不被永久占满；回收 MUST 产生结构化 `tenant_slot_reclaimed` 事件（账本历史、调度器/manager 事件、日志可查）；旧 slotId 的迟到 `release` MUST NOT 误删新持有者槽位。

#### Scenario: A1 独立子进程崩溃不 release，TTL 后另一副本回收获槽并留证

- **GIVEN** 真实 PostgreSQL 共享账本与一个独立 runner 子进程（拿槽后 process.exit(0) 不 release），TTL 注入为短值
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-slot-reclaim --scenario A1`
- **THEN** 退出 0：超过 TTL 后另一副本新请求回收过期槽位并获槽；`tenant_slot_reclaimed` 事件/JSON 日志/账本历史/manager fleet 事件与 snapshot 均记录；迟到旧 slotId 的 release 不误删新槽位

### Requirement: 存活副本心跳续约不被误收且释放幂等

存活 runner MUST 周期心跳续约其槽位（默认间隔 TTL/3），跨超过一个 TTL 不被误回收；`renewSlot` MUST 仅在槽位未过期且归属匹配时续约、已过期槽位 MUST NOT 复活；`release` MUST 幂等，已释放或已回收的槽位 MUST NOT 被二次放行。

#### Scenario: A2 心跳续约跨 TTL 不被误收，release 幂等

- **GIVEN** 存活 runner 默认心跳周期持有槽位
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-slot-reclaim --scenario A2`
- **THEN** 退出 0：存活副本槽位跨 >1 TTL 未被回收；正常 release 幂等且不二次放行；`AGENT_RUNNER_TENANT_SLOT_TTL_MS=0` 关闭回收保持旧行为
