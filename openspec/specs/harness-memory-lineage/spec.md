# Spec: harness-memory-lineage

## Purpose
把 Multi-Harness 记忆分散在 entries.supersedes、source.transfer 与 conflicts 的演化事实投影成确定性的只读血缘图（memory-lineage/1），回答“来自哪个 harness/外部、经过哪些传递、冲突如何解决、当前 active 是谁”，并将断链、循环、多 active、悬空 provenance 作为 fail-closed 异常显式暴露。

## Requirements

### R1 血缘图构建（memory-lineage/1）
- `buildMemoryLineage({tenantId,addressKey,subject,entries,conflicts,bundleIds,focusEntryId,now})` 只纳入 tenant+addressKey+subject 匹配条目；空条目抛 `MEMORY_LINEAGE_INVALID`。
- 节点字段：entryId/status/kind/subject/title/confidence/contentHash/sourceHarness/imported/transfer/supersedes/createdAt/updatedAt/lastVerifiedAt/pinned/usedCount/successCount/contradictedCount/resolvedConflicts。
- 边：`supersede`（newEntryId→oldEntryId）、`transfer`（fromEntryId→entryId；external=fromEntryId 不在本地或来源外部）、`conflict_resolution`（accept_source 的 sourceEntryId→resultEntryId）；节点/边按 entryId 与冲突顺序确定性排序，输入顺序不影响结果。
- `orderChain` 用 Kahn 拓扑并按确定性 tie-break 输出旧→新；存在循环时仍稳定输出并记录 `supersede_cycle`。
- `headEntryId` 取 active 中最新节点；否则链尾；`origin`：根节点若带 transfer 则 `kind=transfer,external=true,entryId=fromEntryId,harness=fromHarness,address=fromAddress`，否则 `kind=local` 指向最早本地节点；`harnesses` 去重保序、`crossHarness` 为来源/链上 harness 跨不止一个；`hops=chain.length-1`。
- `conflicts` 汇总链相关冲突（conflictId/status/action/resultEntryId/at）；`stats` 含 entries/active/superseded/expired/transferredEntries/conflictResolutions/openConflicts/anomalies。

### R2 fail-closed 异常
- `supersede_reference_missing`：supersedes 指向同地址/主题集合外不存在的条目。
- `supersede_cycle`：supersede 图存在环。
- `multiple_active_nodes`：同 address×subject 多个 active。
- `transfer_provenance_invalid`：source.transfer 缺少必要 from scaffold（fromEntryId/from harness 等）。
- `transfer_run_missing`：source.transfer.bundleId 找不到对应 transfer run bundle。
- `transfer_conflict_missing`：source.transfer.conflictId 找不到对应冲突记录。
- `transfer_conflict_unresolved`：entry 引用的冲突仍为 open。
- `conflict_result_missing`：已解决 accept_source 冲突的 resultEntryId 不在链中。
- `collectMemoryLineageAnomalies(lineages,{limit})` 扁平化输出（含 lineageId/addressKey/subject/entryId/code/message），不静默吞掉。

### R3 分组、汇总与 compact
- `buildMemoryLineages` 按 tenant+addressKey+subject 分组构建；`summarizeMemoryLineages` 输出 `memory-lineage-summary/1`（chains/entries/active/superseded/expired/transferredEntries/crossHarnessChains/conflictChains/resolvedConflicts/openConflicts/byOriginHarness/byAnomalyCode/anomalies/maxHops/oldestEntryAt/newestUpdatedAt/asOf）。
- `compactMemoryLineage` 供看板/overview：lineageId/tenantId/addressKey/subject/projectId/scope/headEntryId/headTitle/headStatus/headHarness/origin/harnesses/crossHarness/hops/stats/chain（每节点 entrId/status/kind/sourceHarness/imported/title/createdAt/updatedAt）/conflicts/anomalies/updatedAt。

### R4 PG 只读投影与可见面
- `getMemoryLineage(entryId,{tenantId})`：按租户查条目（跨租户/不存在 null）；加载同地址全部状态条目、同地址冲突、租户 transfer bundleIds 后构建完整 lineage（focusEntryId=entryId）。不写任何表。
- `listMemoryLineages({tenantId,projectId,scope,limit})`：按 tenant 加载 entries/conflicts/bundleIds，分组构建，summary 汇总，compact 行按 anomalies 优先再 updatedAt DESC、lineageId ASC 排序，limit≤50；返回 `{schema:"memory-lineage-list/1",generatedAt,tenantId,total,summary,chains,anomalies(limit 10)}`。
- HTTP：`GET /api/harness/memory/lineage`（tenant/projectId/scope/limit，支持 allProjects/allScopes）返回 `{ok:true,schema:"harness-layer-api/1",tenantId,lineageListSchema:"memory-lineage-list/1",total,summary,chains,anomalies}`；`GET /api/harness/memory/entries/:id/lineage` 返回 `{ok:true,schema:"harness-layer-api/1",tenantId,lineage}`，未知/跨租户 404 `MEMORY_LINEAGE_ENTRY_NOT_FOUND`，匿名 401；overview 新增 `memory.lineage`（`memory-lineage-summary/1` + available/summary/total/recent≤12/anomalies；失败 `{available:false,reason,summary:null,total:null,recent:[],anomalies:[]}`）。
- CLI：`memory lineage --id <entryId> [--tenant]`；`memory lineages [--tenant] [--project] [--scope] [--limit]`；缺 --id 退出码 2；未知 id `MEMORY_LINEAGE_ENTRY_NOT_FOUND`。
- 看板：`observability.html#harness-layer` 新增 `hl-memory-lineage` pill（`N 链`/异常）、卡片「记忆血缘」与 `harnessMemoryLineageTable`；不可用时显式显示原因。
