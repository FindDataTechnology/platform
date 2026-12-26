# harness-memory-lineage Specification

## Purpose
把 Multi-Harness 记忆分散在 entries.supersedes、source.transfer 与 conflicts 的演化事实投影成确定性的只读血缘图（memory-lineage/1），回答“来自哪个 harness/外部、经过哪些传递、冲突如何解决、当前 active 是谁”，并将断链、循环、多 active、悬空 provenance 作为 fail-closed 异常显式暴露。

## Requirements

### Requirement: 血缘图构建（memory-lineage/1）
系统 SHALL 按 tenant+addressKey+subject 从 entries/conflicts/bundleIds 构建确定性 `memory-lineage/1` 血缘图：节点含状态/harness/imported/计数/resolvedConflicts，边含 supersede/transfer/conflict_resolution，`orderChain` 旧→新并确定性 tie-break，head 取 active 最新节点或链尾，origin 追溯本地最早节点或外部 transfer 来源，输出 harnesses/crossHarness/hops/stats；空条目 MUST 抛 `MEMORY_LINEAGE_INVALID`。

#### Scenario: 构建 supersede 链与跨 harness transfer 来源
- **WHEN** 对包含本地 supersede 链、transfer 导入条目与 accept_source 冲突解决记录的输入调用 `buildMemoryLineage`
- **THEN** 返回 `memory-lineage/1`，chain 为旧→新 entryId 数组，headEntryId 为 active 最新节点，origin/harnesses/crossHarness/hops/stats 与真实节点和边一致；节点/边顺序不受输入顺序影响；存在环时仍稳定输出并记录 `supersede_cycle`

### Requirement: fail-closed 血缘异常
系统 SHALL 以 fail-closed 暴露八类血缘异常（`supersede_reference_missing`、`supersede_cycle`、`multiple_active_nodes`、`transfer_provenance_invalid`、`transfer_run_missing`、`transfer_conflict_missing`、`transfer_conflict_unresolved`、`conflict_result_missing`），不自动修复；`collectMemoryLineageAnomalies` MUST 扁平化输出带 lineageId/addressKey/subject/entryId/code/message 的异常行。

#### Scenario: 断链、多 active、非法 provenance 与冲突缺失显式报出
- **WHEN** 条目 supersedes 指向不存在的 entryId、同地址存在多个 active、transfer 缺 bundleId/fromEntryId、bundle/conflict 找不到或冲突未解决/结果缺失
- **THEN** lineage.anomalies 含对应 code 及 entryId/reference/conflictId/bundleId/entryIds 等身份字段；stats.openConflicts 反映未解决冲突；异常不会导致输入被静默丢弃

### Requirement: 血缘分组、汇总与 compact
`buildMemoryLineages` SHALL 按 tenant+addressKey+subject 分组构建；`summarizeMemoryLineages` MUST 输出 `memory-lineage-summary/1`（chains/entries/active/superseded/expired/transferredEntries/crossHarnessChains/conflictChains/resolvedConflicts/openConflicts/byOriginHarness/byAnomalyCode/anomalies/maxHops/oldestEntryAt/newestUpdatedAt/asOf）；`compactMemoryLineage` MUST 输出供看板/overview 的 compact 行（lineageId/addressKey/subject/head/chain/conflicts/anomalies/updatedAt 等）。

#### Scenario: 分组、汇总与 compact 确定性
- **WHEN** 对多地址、多主题条目调用 `buildMemoryLineages` 并计算 summary/compact，打乱 entries/conflicts/bundleIds 顺序后重算
- **THEN** 两次结果深度相等；summary 计数与分组一致；compact 行含 head 标题/状态/harness、chain 节点摘要、conflicts 与 anomalies

### Requirement: PG 只读记忆血缘投影
`getMemoryLineage(entryId,{tenantId})` SHALL 按租户查条目并加载同地址全部状态条目、冲突与 transfer bundleIds 后构建完整 lineage（focusEntryId=entryId），不写任何表；未知或跨租户 MUST 返回 null/404。`listMemoryLineages({tenantId,projectId,scope,limit})` MUST 返回 `memory-lineage-list/1`，compact 行按 anomalies 优先再 updatedAt DESC、lineageId ASC 排序，limit≤50。

#### Scenario: 租户隔离的只读查询
- **WHEN** 通过 PG store 调用 `getMemoryLineage`/`listMemoryLineages`（含跨租户 id 与分页 limit）
- **THEN** 只返回当前租户数据，跨租户/不存在条目返回 null；列表含 generatedAt/tenantId/total/summary/chains/anomalies 且不修改任何表

### Requirement: 记忆血缘 HTTP 与 CLI 可见面
系统 SHALL 提供 `GET /api/harness/memory/lineage` 与 `GET /api/harness/memory/entries/:id/lineage`（匿名 401、未知/跨租户 404 `MEMORY_LINEAGE_ENTRY_NOT_FOUND`），overview MUST 暴露 `memory.lineage`（`memory-lineage-summary/1` + available/summary/total/recent≤12/anomalies，失败显式 `available:false`）；CLI MUST 支持 `facet spec memory lineage --id <entryId> [--tenant]` 与 `memory lineages [--tenant] [--project] [--scope] [--limit]`，缺 `--id` 退出码 2。

#### Scenario: HTTP/CLI/overview 返回同一血缘摘要
- **WHEN** 运行 `facet spec memory lineage`/`lineages`、读取 HTTP lineage 路由或 `/api/harness/overview` 的 `memory.lineage`
- **THEN** 三处 lineage/compact/summary 数据一致，缺参或未知 id 返回结构化错误与正确状态码

### Requirement: 记忆血缘看板展示
`observability.html#harness-layer` SHALL 新增 `hl-memory-lineage` pill（链数与异常）、卡片“记忆血缘”与 `harnessMemoryLineageTable`，不可用时显式显示原因，不得伪造零值。

#### Scenario: 看板渲染血缘卡片与异常
- **WHEN** 打开 observability.html 的 Harness 层且 overview 返回 memory.lineage 数据或失败
- **THEN** 页面渲染 pill、卡片与血缘表，展示 chains/跨 harness/传递/异常；失败时显示不可用原因而非空数据伪装成功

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
