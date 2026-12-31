# tenant-slot-reclaim Specification

## Purpose
共享租户配额账本的槽位带归属与心跳，持有者崩溃后过期槽位被自动回收，存活副本不被误收，已回收槽位不二次放行。

## Requirements

### Requirement: 持槽副本崩溃后过期槽位被回收并结构化留证

共享账本槽位 MUST 记录 `heartbeat_at`；持有槽位的 runner 崩溃不再续约，槽位超过可配置 TTL（默认 60s，可注入缩短）后，另一副本的下一次准入/等待轮询/显式 sweep **或后台周期 sweep** MUST 原子回收该槽位并让新请求获槽，租户配额不被永久占满（空闲租户亦然）；回收 MUST 产生结构化 `tenant_slot_reclaimed` 事件（账本历史、调度器/manager 事件、日志可查）；旧 slotId 的迟到 `release` MUST NOT 误删新持有者槽位。

#### Scenario: A1 独立子进程崩溃不 release，TTL 后另一副本回收获槽并留证

- **GIVEN** 该场景的前提见故事 `us-wxr-tenant-slot-reclaim`
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story `us-wxr-tenant-slot-reclaim` --scenario A1`
- **THEN** 退出 0（探针真跑通过）

### Requirement: 存活副本心跳续约不被误收且释放幂等

存活 runner MUST 周期心跳续约其槽位（默认间隔 TTL/3），跨超过一个 TTL 不被误回收；`renewSlot` MUST 仅在槽位未过期且归属匹配时续约、已过期槽位 MUST NOT 复活；`release` MUST 幂等，已释放或已回收的槽位 MUST NOT 被二次放行。

#### Scenario: A2 心跳续约跨 TTL 不被误收，release 幂等

- **GIVEN** 存活 runner 默认心跳周期持有槽位
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-slot-reclaim --scenario A2`
- **THEN** 退出 0：存活副本槽位跨 >1 TTL 未被回收；正常 release 幂等且不二次放行；`AGENT_RUNNER_TENANT_SLOT_TTL_MS=0` 关闭回收保持旧行为

### Requirement: 过期槽位由后台周期 sweep 回收，且回收通知按租户分发

runner MUST 在租户 TTL 回收启用时按周期触发过期槽位回收（间隔 `max(1000, floor(TTL/2))`，`AGENT_RUNNER_TENANT_SLOT_SWEEP_MS` 可覆盖、显式 0 关闭、TTL 关闭则不起定时器）；一次 sweep 回收多个租户的槽位时 MUST 为每个租户各发一条 NOTIFY，回收记录 MUST 带 `trigger=sweep`；关闭（SIGTERM/SIGINT）MUST 先停 sweep 再关账本与连接池。

#### Scenario: A1 一次全局 sweep 回收两租户过期槽位并每租户一条 NOTIFY

- **GIVEN** 真实 PostgreSQL 共享账本、两个租户各有过期槽位、sweep 启用
- **WHEN** 运行 A1 探针（`node scripts/test-wanxing-runtime-stories.mjs --story `us-wxr-tenant-slot-sweep` --scenario A1`）
- **THEN** 退出 0：两租户过期槽位被同一轮 sweep 回收、`notificationsSent=2`、记录 `trigger=sweep`；A0 覆盖间隔推导（默认半 TTL、下限 1s、显式 0 关闭、TTL 关闭不 sweep）

### Requirement: 多进程 SIGKILL 后空闲租户靠 sweep 清干净死副本槽位

3 个真实子进程各持 1 槽、一个等待者排队时，对任一子进程 `SIGKILL` MUST 在 TTL 后由其槽位被 sweep 回收、等待者被跨进程 NOTIFY 唤醒并获准；演练 MUST 断言是 sweep（不是 `release`）回收、且 sweep 单独即可在无等待请求时把所有死副本槽位清空。

#### Scenario: A2 3 子进程持槽 → SIGKILL → sweep 回收 + NOTIFY 唤醒等待者获准

- **GIVEN** 3 个真实子进程各持 1 槽，父进程排队第 4 个请求，租户保持空闲
- **WHEN** 运行 A2 探针（`scripts/tenant-slot-kill-drill.mjs --json`）（`node scripts/test-wanxing-runtime-stories.mjs --story `us-wxr-tenant-slot-sweep` --scenario A2`）
- **THEN** 退出 0：`ok=true`、5 项检查全 true、timeline 含 `child_sigkilled` 与 `drained(active=1)`
