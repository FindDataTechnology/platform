# Spec: harness-memory-transfer

## Purpose
让 active 记忆可以跨 harness/作用域以确定性、可验证、可审计的方式传递：导出为 digest 寻址 bundle，导入先做 fail-closed 规划（默认 dry-run），显式 apply 才事务写入并保留 provenance，冲突默认不覆盖。

## Requirements

### R1 记忆传递 bundle（memory-transfer-bundle/1）
- `buildMemoryTransferBundle({entries, source, expectedSource, harness, note, generatedAt})` 只接受 `status=active` 条目，拒绝空集合/超过 200 条/缺证据/非法 kind/重复 sourceEntryId；sourceEntryId 必填且按字典序排序；source.harness 必填。
- 条目只包含 sourceEntryId、kind、subject、title、body、confidence、evidenceRefs、tags 与来源（harness/role/changeId/agentId），不包含 used/success/contradicted 计数器、pinned、reviewed* 等本地运行状态。
- digest 覆盖 `{source, generatedAt, note, items}` 的规范 JSON，`bundleId = "mtb:" + digest.slice(0,20)`；summary 给出 items 与 kinds 计数。
- `verifyMemoryTransferBundle` 校验 schema、items 非空且 ≤200、每条证据/kind/sourceEntryId 唯一与 source 匹配、digest 与 bundleId 一致；任一失败抛错 fail-closed。

### R2 导入规划（memory-transfer-plan/1）
- `normalizeMemoryTransferPolicy` 仅接受 `skip`（默认）或 `supersede`；`planMemoryTransferImport({bundle, target, existingEntries, onConflict, now})` 先验证 bundle 与目标地址。
- 按目标地址用 `normalizeMemoryEntry` 重算内容 hash：同内容且 active → duplicate；同内容但非 active → skip（不复活）；同 subject 不同内容且 active：策略 skip → conflict（不覆盖，不下发写入），策略 supersede → supersede（Supersede 旧 active id 填入新条目 supersedes 与 conflictEntryIds）；无冲突 → insert。
- 仅 insert/supersede 生成写入条目：重置 usedCount/successCount/contradictedCount=0、pinned=false、reviewed* null、时间=now；`source` 保留原来源并追加 `transfer: {bundleId, bundleDigest, fromEntryId, from:{tenantId,projectId,scope,harness}, importedAt}`；summary 给出 total/insert/supersede/duplicate/conflict/skip/planned。
- `buildMemoryTransferImportId` 生成 `mti:<sha1[:20]>`，输入覆盖 bundleId、目标地址、策略、apply、actor、note、时间；apply 与 dry-run 的 ID 不同。

### R3 PG 审计与事务 apply
- 新增 `harness_memory_transfer_runs`（run_id PK、schema、tenant_id、project_id、scope、address_key、bundle_id、bundle_digest、source/note/summary/items jsonb、policy、apply、actor、created_at）与 tenant/bundle 索引。
- `exportMemoryTransfer` 按 tenant/project/scope 读取 active 记忆并生成 bundle；空作用域失败关闭。
- `runMemoryTransferImport`：事务内先校验 bundle 再检查 runId 是否已存在——同租户返回已有结果 `duplicate=true`，其他租户抛 `MEMORY_TRANSFER_RUN_CONFLICT`（409）；查询目标地址条目（apply 时 FOR UPDATE）；dry-run 只写 run 记录不改条目，apply 对 supersede 先更新旧 active 为 superseded 再插入新条目；compact items 记录 sourceEntryId/entryId/action/reason/existingEntryId/supersedes/applied；summary 含 applied；任一步失败整体回滚。
- `getMemoryTransferRun(runId,{tenantId})` 按租户返回或 null；`listMemoryTransferRuns({tenantId,projectId,scope,apply,limit})` 按 created_at DESC, run_id ASC 返回。

### R4 可见面
- HTTP：`GET /api/harness/memory/transfer/export`（tenant/project/scope/harness/note）返回 `memory-transfer-export/1`；`POST /api/harness/memory/transfer/import` 接收 `{projectId, scope, bundle, onConflict, apply, actor, note, runId}`，默认 dry-run、`apply:true` 才写入，返回 `memory-transfer-import/1`；`GET /api/harness/memory/transfer/runs` 支持 projectId/scope/apply/limit；`GET .../runs/:id` 跨租户或不存在 404；匿名 401、篡改 bundle 400、跨租户 run 冲突 409。
- overview：`memory.transfer` 暴露 schema/total/recent(前8)/lastRun。
- CLI：`facet spec memory transfer-export [--tenant] [--project] [--scope] [--harness] [--note]`；`memory transfer-import --file <bundle.json>|--bundle '<json>' [--tenant] [--project] [--scope] [--on-conflict] [--apply] [--actor] [--note] [--run-id]`；`memory transfer-runs [--tenant] [--project] [--scope] [--apply] [--limit]`。
- 看板：`observability.html#harness-layer` 新增「记忆传递」pill、卡片与运行表（批次/bundle、来源→目标、模式/策略、结果分布、操作者/备注、时间）；读不到时显式降级。
