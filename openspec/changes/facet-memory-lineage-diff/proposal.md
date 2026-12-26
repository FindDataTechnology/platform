---
stories: [us-collab-memory-lineage]
---

# Change: facet-memory-lineage-diff

## Why

记忆血缘（`memory-lineage/1`）已经能对单个地址给出确定性的 supersede / transfer / conflict 图与 fail-closed 异常，但长期迭代里还需要回答“这一轮之后，哪些记忆链新出现/消失/换了 active 头，哪些血缘异常被打开或收敛”。没有差异层时，人和智能体只能拿两份完整列表手工比对，既不可复现也容易漏掉异常回归。本 change 为血缘模块补上纯函数差异核心、无数据库依赖的 CLI 可见面和文档/规范，使记忆层可以按迭代轮次审计演化。

## What Changes

- **纯核心 `lib/memory-lineage.js`**：新增 `MEMORY_LINEAGE_DIFF_SCHEMA = "memory-lineage-diff/1"` 与 `diffMemoryLineages(before, after, { now })`：
  - 输入兼容 lineage 数组、`{ lineages: [...] }`、`{ chains: [...] }` 与 `{ lineage: {...} }`；按 `lineageId` 去重，同一输入内重复或缺少 `lineageId` 时 fail-closed，抛 `MEMORY_LINEAGE_DIFF_INVALID`。
  - 输出 `memory-lineage-diff/1`：`asOf`、`before/after` 概览（chains/anomalies/crossHarnessChains）、`summary`（added/removed/changed/unchanged、anomaliesOpened/anomaliesResolved、headChanges、crossHarnessChanges、byAnomalyOpened/byAnomalyResolved）、`added`、`removed`、`changed`（含 `changedFields`、前后快照、`anomaliesOpened/anomaliesResolved`、`entriesAdded/entriesRemoved`）、`unchanged`（lineageId 数组）与 `anomalies.opened/resolved` 扁平列表。
  - 只比较确定性内容（`headEntryId/headStatus/headHarness`、`crossHarness/harnesses`、`origin`、`stats`、`chain` entryIds、anomaly 身份键），忽略生成时间等噪声字段；异常身份键由 `code` + `entryId/reference/conflictId/bundleId/entryIds` 组成，输入顺序不影响结果。
  - 全量排序与计数确定性：`added/removed/changed/unchanged` 按 `lineageId` 升序，`anomalies.opened/resolved` 按 `code/addressKey/entryId` 等稳定键升序。
- **CLI 可见面 `facet/cli/spec-commands.mjs`**：新增 `facet spec memory lineage-diff --before <before.json> --after <after.json>`，直接读两份 JSON 文件并输出 `{ ok: true, schema: "harness-layer-cli/1", diff }`；不连接 PG。缺任一参数时抛出 `USAGE` 并退出码 2。同步补 usage 注释与帮助文本。
- **测试**：新增 `test/memory-lineage-diff.test.mjs`（纯函数，含由真实 `buildMemoryLineage` 产物驱动的 opened/resolved anomalies、head 变更、crossHarness 变更、包装输入、重复/缺 id fail-closed 与确定性排序）和 `test/memory-lineage-diff-cli.test.mjs`（通过 `node facet/cli/facet.js spec memory lineage-diff ...` 黑盒验证成功输出与缺参退出码 2，不依赖 PG）。
- **文档**：`docs/multi-harness-memory.md` 追加记忆血缘差异章节，说明 schema、CLI 用法、测试入口与无数据库依赖语义。

## Stories

- `us-collab-memory-lineage` — 记忆血缘与跨 harness 溯源审计（沿用既有故事，不新增蓝图故事/契约计数）

## Impacts

- 代码：`lib/memory-lineage.js`、`facet/cli/spec-commands.mjs`。
- 测试：`test/memory-lineage-diff.test.mjs`（新增）、`test/memory-lineage-diff-cli.test.mjs`（新增）。
- 文档/规范：`docs/multi-harness-memory.md`、本 change 的 spec delta。
- 不新增表、不改任何 PG 存储写入事务、不改 HTTP 路由、不改看板 DOM、不新增蓝图故事或 harness-contract 计数。