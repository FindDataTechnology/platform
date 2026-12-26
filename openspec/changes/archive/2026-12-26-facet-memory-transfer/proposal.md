---
stories: [us-collab-memory-transfer]
---

# Change: facet-memory-transfer

## Why
Multi-Harness 长期协作要求记忆可跨 harness/作用域稳定传递与复用。此前只有单作用域内的候选沉淀、维护、评审与批量治理，没有可验证的导出/导入载体：手工复制或让模型重述会丢失证据与 provenance，也会把来源本地计数/固定状态错误带入目标作用域，且冲突覆盖缺少 fail-closed 策略。本轮补齐“digest 寻址 bundle 导出 + dry-run 冲突规划 + 显式事务 apply 审计”。

## What Changes
- 纯核心 `lib/memory-transfer.js`：
  - `buildMemoryTransferBundle` / `verifyMemoryTransferBundle`：`memory-transfer-bundle/1` 只导出 active 记忆的内容/证据/来源（不含 used/success/contradicted/pinned/reviewed 本地状态），按 sourceEntryId 排序、证据必填、重复/非法 kind/空集合/超限 fail-closed；digest 覆盖 source/generatedAt/note/items，bundleId=`mtb:<sha1[:20]>`。
  - `planMemoryTransferImport`：`memory-transfer-plan/1` 按目标地址重算内容 hash，给出 insert / supersede / duplicate / conflict / skip 动作；duplicate 幂等跳过，conflict 默认 skip 不覆盖，仅显式 `onConflict=supersede` 替换旧 active，目标同内容非 active 记 skip 不复活；新条目重置本地状态并写 `source.transfer` provenance。
  - `buildMemoryTransferImportId`：确定性与顺序敏感的 `mti:<sha1[:20]>` 运行 ID（覆盖 bundleId/目标/策略/模式/actor/note/时间）。
- PG 存储 `lib/harness-layer-store.js`：新增 `harness_memory_transfer_runs`（run_id PK、bundle_id/digest、source/policy/apply/actor/note/summary/items、tenant/project/scope、created_at）；`exportMemoryTransfer`、`runMemoryTransferImport`（dry-run 只落审计不改条目；显式 apply 单事务内行锁目标地址、supersede 旧 active 并插入新条目、幂等重放 duplicate=true、跨租户冲突 409）、`getMemoryTransferRun`、`listMemoryTransferRuns`。
- 可见面：`facet/harness-routes.js` 新增 `GET /api/harness/memory/transfer/export`、`POST /api/harness/memory/transfer/import`、`GET /api/harness/memory/transfer/runs`、`GET .../runs/:id`，overview 新增 `memory.transfer`；`facet/cli/spec-commands.mjs` 新增 `memory transfer-export` / `transfer-import` / `transfer-runs`；`observability.html#harness-layer` 新增记忆传递 pill、卡片与运行表。
- 测试/规范：新增 `test/memory-transfer.test.mjs`（4 项纯测试）与 `test/memory-transfer-pg.test.mjs`（真实 PG/HTTP/CLI/overview 2 项）；扩展 `facet/observability-html.test.mjs` 与契约计数测试；蓝图 v21 新增第二十五条故事 `us-collab-memory-transfer`；能力种子新增 4 个 ready 能力；三份文档补章。

## Stories
- `us-collab-memory-transfer` — 跨 harness 记忆传递（蓝图第二十五条故事，挂载本 change）

## Impacts
- 代码：`lib/memory-transfer.js`（新增）、`lib/harness-layer-store.js`、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`facet/web/public/observability.html`、`scripts/seed-harness-capabilities.mjs`。
- 测试：`test/memory-transfer.test.mjs`（新增）、`test/memory-transfer-pg.test.mjs`（新增）、`facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v21、`docs/spec-driven-harness.md`、`docs/capability-runtime.md`、`docs/multi-harness-memory.md`、本 change 规范与 `openspec/specs/harness-memory-transfer/spec.md`。
