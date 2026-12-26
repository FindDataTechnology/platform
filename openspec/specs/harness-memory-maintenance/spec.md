# Harness Memory Maintenance Spec

## ADDED Requirements

### Requirement: Deterministic maintenance plan
系统 SHALL 对 active 记忆按确定性策略输出 `memory-maintenance/1` 计划：矛盾主导（`contradictedCount >= maxContradictions` 且大于 `successCount`）或超过 `maxAgeDays` 且从未复用（`usedCount = 0 && successCount = 0`）判 `expire`；未验证矛盾、矛盾压力、低置信（`confidence < minConfidence`）或陈旧空闲（超过 `staleDays`）判 `review`；其余 `keep`。`superseded` / `expired` 不产生动作。

#### Scenario: Policy classification
- **GIVEN** active 记忆同时包含矛盾主导、从未复用过期、低置信、陈旧空闲与近期成功复用条目
- **WHEN** 调用 `evaluateMemoryMaintenance(entries, { now, policy })`
- **THEN** 每类得到稳定 action/reason，排序为 expire → review → keep（同组按空闲天数降序、entryId 升序）

### Requirement: Dry-run default and audited apply
系统 SHALL 默认 dry-run；只有显式 `apply` 才把 `expire` 动作迁移为 `status = 'expired'`，写入 `expired_at` 与 `maintenance:<reason>`，不物理删除。每次计划/应用运行 SHALL 持久化到 `harness_memory_maintenance_runs`，按 tenant/project/scope 隔离。

#### Scenario: Apply expiry
- **GIVEN** 共享 PG `facet` 库有矛盾与陈旧 active 记忆及跨租户条目
- **WHEN** 先 dry-run 再 `apply: true` 运行维护
- **THEN** dry-run 不改条目但记录 run；apply 仅将 expire 条目迁为 expired，不删除行；跨租户条目保持 active；再次 apply 幂等

### Requirement: Successful reuse feedback
成功回合记录注入记忆复用回执时，首次写入 SHALL 同时递增 `used_count` 与 `success_count` 并刷新 `last_verified_at`；同 `entryId + turnKey` 幂等重放不重复计数。

#### Scenario: Reuse success feedback
- **GIVEN** active 记忆被注入上下文包并记录成功回合复用回执
- **WHEN** 同一 turnKey 重放或新 turn 再次记录
- **THEN** 首次 `usedCount=1 / successCount=1 / lastVerifiedAt=now`；重放不变；新 turn 递增为 2

### Requirement: Expired memories exit active context
`status = 'expired'` 的记忆 SHALL 被 active 上下文包与上下文评估排除；health 只按 active 统计复用/矛盾。

#### Scenario: Expired excluded
- **GIVEN** 条目已被显式 apply 过期
- **WHEN** 调用 `memoryContextPack` 与 `memoryHealth`
- **THEN** 过期条目不在 citations，health.expired 计入且 active 不再包含

### Requirement: Surface
系统 SHALL 提供 `GET/POST /api/harness/memory/maintenance`、`GET /api/harness/memory/maintenance/runs`、`overview.memory.maintenance`、CLI `facet spec memory maintenance [--apply]` / `maintenance-runs`，以及 `observability.html#harness-layer` 记忆维护 pill/卡片/表格。

#### Scenario: Surface parity
- **GIVEN** 已启动 Harness HTTP 路由、CLI 与看板
- **WHEN** 调用维护读面与 apply 入口
- **THEN** 匿名 401；GET 返回计划与 runs；POST 默认 dry-run、显式 apply 返回 expiredEntryIds；overview 与 CLI JSON 与 PG 一致；看板展示维护动作表与原因/反馈/年龄字段
