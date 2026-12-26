---
stories: [us-collab-memory-lineage]
---

# Change: facet-memory-lineage

## Why
前九轮已经让记忆具备跨 harness 传递、冲突收件箱与显式解决、评审/维护/评审批量，但"某条记忆从哪来、经过哪些 harness、被哪些 supersede/transfer/conflict 演化、链条是否断裂"只能分别在 entry.source.transfer、supersedes 与 conflicts 里零散拼凑。Multi-Harness 迭代需要可审计、可复核的只读血缘图，并把断链/循环/多 active/悬空 provenance 作为 fail-closed 异常显式暴露，避免智能体把断链记忆当成可靠来源复用。

## What Changes
- 纯核心 `lib/memory-lineage.js`：
  - `buildMemoryLineage`：`memory-lineage/1`，按 tenant+addressKey+subject 聚合条目，节点含 status/kind/sourceHarness/imported/transfer/supersedes/usedCount/successCount/contradictedCount/resolvedConflicts；边含 `supersede`（新→旧）、`transfer`（fromEntryId→entryId）、`conflict_resolution`（accept_source source→result）；Kahn 拓扑旧→新排序并确定性打破并列；active 最新为 `headEntryId`，否则链尾；`origin` 为最早本地节点或外部 transfer 来源（external=true 指向 fromEntryId/fromHarness/fromAddress，不复制外部条目）；汇总 `harnesses/crossHarness/hops/conflicts/stats/anomalies`。
  - 八类异常 fail-closed：`supersede_reference_missing`、`supersede_cycle`、`multiple_active_nodes`、`transfer_provenance_invalid`、`transfer_run_missing`、`transfer_conflict_missing`、`transfer_conflict_unresolved`、`conflict_result_missing`。
  - `buildMemoryLineages`（分组）、`summarizeMemoryLineages`（`memory-lineage-summary/1`：chains/entries/active/superseded/expired/transferredEntries/crossHarnessChains/conflictChains/resolvedConflicts/openConflicts/byOriginHarness/byAnomalyCode/anomalies/maxHops/oldestEntryAt/newestUpdatedAt/asOf）、`collectMemoryLineageAnomalies`、`compactMemoryLineage`（看板/overview 列表行）。
- PG 只读投影 `lib/harness-layer-store.js`：`getMemoryLineage(entryId,{tenantId})` 加载同地址全部状态条目、同地址冲突与租户 transfer bundle 存在性后构建完整 lineage（跨租户/不存在返回 null 由上层 404）；`listMemoryLineages({tenantId,projectId,scope,limit})` 分组并按异常优先+updatedAt DESC 排序输出 compact 行，limit≤50。不新增表、不改任何写入事务。
- 可见面：`facet/harness-routes.js` 新增 `GET /api/harness/memory/lineage`、`GET /api/harness/memory/entries/:id/lineage`（404 `MEMORY_LINEAGE_ENTRY_NOT_FOUND`）；overview 新增 `memory.lineage`（`memory-lineage-summary/1` summary/total/recent≤12/anomalies，失败时 available=false 不伪造 0）；`facet/cli/spec-commands.mjs` 新增 `memory lineage --id` / `memory lineages`；`observability.html#harness-layer` 新增记忆血缘 pill、卡片与 `harnessMemoryLineageTable`（主题/地址/origin→当前 harness/条目链/深度状态/传递冲突/异常）。
- 测试/规范：新增 `test/memory-lineage.test.mjs`（6 项纯测试）与 `test/memory-lineage-pg.test.mjs`（真实 PG/HTTP/CLI/overview 1 项）；扩展 `facet/observability-html.test.mjs` 与契约计数测试（27 故事 / 15 带契约 / 12 changes）；蓝图 v23 新增第二十七条故事；能力种子新增 4 个 ready 能力；三份文档补章。

## Stories
- `us-collab-memory-lineage` — 记忆血缘与跨 harness 溯源审计（蓝图第二十七条故事，挂载本 change）

## Impacts
- 代码：`lib/memory-lineage.js`（新增）、`lib/harness-layer-store.js`、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`facet/web/public/observability.html`、`scripts/seed-harness-capabilities.mjs`。
- 测试：`test/memory-lineage.test.mjs`（新增）、`test/memory-lineage-pg.test.mjs`（新增）、`facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v23、`docs/spec-driven-harness.md`、`docs/capability-runtime.md`、`docs/multi-harness-memory.md`、本 change 规范与 `openspec/specs/harness-memory-lineage/spec.md`。
