# Spec Delta: harness-memory-lineage — lineage diff

## ADDED Requirements

### Requirement: 记忆血缘差异比较
系统 SHALL 在 `lib/memory-lineage.js` 导出 `MEMORY_LINEAGE_DIFF_SCHEMA = "memory-lineage-diff/1"` 与 `diffMemoryLineages(before, after, { now } = {})`，对两份血缘快照做确定性差异计算，并返回 `memory-lineage-diff/1` 结构，供持续迭代的血缘审计与 CLI 消费。

#### Scenario: 输入归一化与 fail-closed
- **Given** 调用方传入 lineage 数组、`{ lineages }`、`{ chains }` 或 `{ lineage }` 任一形态
- **When** 调用 `diffMemoryLineages`
- **Then** 四种合法形态都被归一化为同一 lineage 集合；同一输入内出现重复 `lineageId`、缺少 `lineageId` 或非对象/非列表输入时抛出 `MEMORY_LINEAGE_DIFF_INVALID`，不静默丢弃

#### Scenario: 链增删、变更与不变
- **Given** 两份 lineage 快照，其中部分 `lineageId` 只出现在 after（新增）、只出现在 before（移除）、两边都有但 head/crossHarness/origin/stats/chain/anomalies 有变化（变更）、两边完全相同（不变）
- **When** 调用 `diffMemoryLineages`
- **Then** `added/removed/changed/unchanged` 按 `lineageId` 升序归类；`changed` 内给出 `changedFields`、前后快照与 `headChanged/fromHeadEntryId/toHeadEntryId/crossHarnessChanged/entriesAdded/entriesRemoved`；`summary` 的 added/removed/changed/unchanged 计数与列表长度一致

#### Scenario: 血缘异常打开与收敛
- **Given** before 与 after 两份由真实 `buildMemoryLineage` 产出的链，after 新增一个 anomaly、同时 before 中另一个 anomaly 不再出现
- **When** 调用 `diffMemoryLineages`
- **Then** `anomalies.opened` 列出新增异常（带 lineageId/addressKey/subject/code/entryId 等身份字段）、`anomalies.resolved` 列出消失异常；`summary.anomaliesOpened/anomaliesResolved` 与 `byAnomalyOpened/byAnomalyResolved` 计数一致；仅 `updatedAt/generatedAt` 等噪声变化不会被判为 changed

#### Scenario: 顺序无关与 CLI 可见面
- **Given** 打乱输入的 lineage/anomaly 顺序，以及两份合法的 before/after JSON 文件
- **When** 调用 `diffMemoryLineages` 或运行 `facet spec memory lineage-diff --before <file> --after <file>`
- **Then** 纯函数输出逐字段一致；CLI 输出 `{ ok: true, schema: "harness-layer-cli/1", diff }` 且不连接 PG；缺 `--before` 或 `--after` 时退出码为 2 并返回 `USAGE` 错误