# Spec: harness-memory-conflict-resolution

## Purpose
把跨 harness 记忆传递中默认 skip 的主体冲突变成持久化、可审计、可显式解决的收件箱对象：冻结双方快照，只允许 keep_target / merge_evidence / accept_source 三种动作；目标已变化或已解决时 fail-closed，杜绝静默覆盖和自动合并。

## Requirements

### R1 冲突记录与确定性标识（memory-conflict/1）
- `buildMemoryConflictId({tenantId,target,bundleId,sourceEntryId,targetEntryId,conflictEntryIds})` 生成 `mcf:<sha1[:20]>`：覆盖租户/目标地址/bundleId/双方条目 ID，`conflictEntryIds` 去重排序，缺失关键字段抛 `MEMORY_CONFLICT_INVALID`。
- `buildMemoryConflictRecord({tenantId,projectId,scope,runId,bundleId,bundleDigest,bundleSource,sourceItem,targetEntry,conflictEntryIds,now})`：校验 runId/bundleId/bundleDigest、target active 且地址匹配、sourceItem 有 sourceEntryId/合法 kind/title/body/至少一条 evidenceRefs、双方 subject 一致；冻结 sourceItem、targetSnapshot（含 contentHash/title/body/evidence/tags/source/updatedAt）与 targetContentHash，保存来源 tenant/project/scope/harness 和 run/bundle provenance。
- 冲突初始 `status=open`、`resolution=null`；`normalizeMemoryConflictAction` 接受 keep/keep-target/keep_target、accept/accept-source/accept_source、merge/merge-evidence/merge_evidence；`normalizeMemoryConflictStatus` 接受 open/resolved/all（非法分别抛 `MEMORY_CONFLICT_ACTION_INVALID` / `MEMORY_CONFLICT_STATUS_INVALID`）。

### R2 显式解决规划（memory-conflict-resolution/1）
- `planMemoryConflictResolution({conflict,targetEntries,action,actor,note,now})` 只读规划：冲突必须 open（否则 `MEMORY_CONFLICT_ALREADY_RESOLVED`），目标必须存在、同地址、active 且 contentHash 与快照一致（否则 `MEMORY_CONFLICT_TARGET_STALE`）。
- `keep_target`：不修改条目，`resultEntryId=targetEntryId`。
- `merge_evidence`：只并集目标 evidenceRefs 与 sourceItem.evidenceRefs、tags（去重保序），返回 `entryPatch` 与 addedEvidenceRefs/addedTags；不改 title/body/confidence/contentHash。
- `accept_source`：同地址同 subject 的 active 条目（含 target）全部列入 `supersedeEntryIds`；用目标地址 `normalizeMemoryEntry` 生成新 active 条目，重置 used/success/contradicted=0 与 pinned/reviewed 状态，`source` 保留来源并写 `transfer:{bundleId,bundleDigest,fromEntryId,from:{tenantId,projectId,scope,harness},importedAt,conflictId,resolvedBy}`，`supersedes=supersedeEntryIds`。
- 规划输出含确定性 `mcr:<sha1[:20]>` resolutionId、schema、actor/note/at、resultEntryId 与 supersedeEntryIds/entryPatch/newEntry。

### R3 PG 持久化与事务解决
- 新增 `harness_memory_conflicts`（conflict_id PK、schema、tenant/project/scope/address_key、run/bundle/digest、source/source_entry_id、target_entry_id/target_content_hash、conflict_entry_ids/source_item/target_snapshot、status、resolution_action/resolution_id/resolution_note/resolved_by/resolved_at/result_entry_id/resolution_details、created_at/updated_at）与 tenant/status、tenant/run、tenant/address/status 索引。
- `runMemoryTransferImport`：当 `apply=true` 且 item.action=conflict 时，在同一事务内构建并插入冲突行（`ON CONFLICT (conflict_id) DO NOTHING`），compact item 追加 `conflictId`（dry-run 为 null，apply 其他动作亦为 null）；重放同 runId 不重复建行，同 bundle/同目标/同来源再次导入保持同一冲突 ID 不新增行。
- `getMemoryConflict(id,{tenantId})` 按租户过滤；`listMemoryConflicts({tenantId,projectId,scope,runId,status,limit})` 默认 status=open、open 优先且 created_at DESC、conflict_id ASC，limit≤500。
- `resolveMemoryConflict(id,{tenantId,action,actor,note,nowMs})`：缺少/跨租户抛 `MEMORY_CONFLICT_NOT_FOUND`；事务内 `FOR UPDATE` 锁冲突行与目标地址全部条目，调用纯规划；merge 更新 evidence_refs/tags/updated_at；accept 先 supersede 旧 active 再插入新 active 条目；`UPDATE ... WHERE status='open' RETURNING *` 写解决列与 resolution_details；已解决再解抛 `MEMORY_CONFLICT_ALREADY_RESOLVED`；返回 `memory-conflict-resolution/1` 结果与最新 conflict。

### R4 可见面
- HTTP：`GET /api/harness/memory/conflicts`（tenant/projectId/scope/status/runId/limit）返回 `{ok,schema:"harness-layer-api/1",tenantId,status,count,conflicts}`；`GET /api/harness/memory/conflicts/:id` 不存在或跨租户 404 `MEMORY_CONFLICT_NOT_FOUND`；`POST /api/harness/memory/conflicts/:id/resolve` 接收 `{action,note,actor?}`（认证 principal 优先），返回 `schema:"memory-conflict-resolution/1"`；非法动作/状态 400、已解决/target stale 409、匿名 401。
- overview：`memory.conflicts` 暴露 `schema:"memory-conflicts/1"`、summary、total、open、recent（最多 12）、recentOpen（最多 10）。
- CLI：`facet spec memory conflicts [--tenant] [--project] [--scope] [--status open|resolved|all] [--run] [--limit]`（输出 summary）、`memory conflict --id <id>`、`memory conflict-resolve --id <id> --action ... [--actor] [--note] [--tenant]`（输出 `resolutionSchema`）。
- 看板：`observability.html#harness-layer` 新增「记忆冲突」pill（open/total）、卡片与 `harnessMemoryConflictTable`（冲突/来源→目标 scope、双方内容摘要、证据/标签差异、状态/解决方式、时间）；读不到时显式降级。