---
lane: fix
stories:
  - us-bench-batch-quarantine
---

# Change: bench-batch-quarantine-evidence

## Why

`us-bench-batch-quarantine`（异常批次可隔离，不污染领域统计）的实现在本仓落地：

- `lib/bench-batch-quarantine.js`：纯函数规则。`quarantineBatch` 把一次离群批次标记隔离（必须附非空理由，重复隔离被拒，不静默覆盖原因），追加到 append-only 隔离账本（`quarantine` / `revoke` 事件）；`revokeBatchQuarantine` 复核撤销隔离必须附非空复核理由（撤销非静默），账本保留原隔离事件与撤销事件；`summarizeBenchDomains` 计算三域（legal / gov / ontology）汇总，自动排除隔离中的批次并在 `excluded_count`、`quarantined[].reason` 与 `note`/`annotations` 中注明，批次本体与理由保持可查；撤销后汇总数字恢复含该批，`reinstated[]` 与 `note` 保留原隔离理由与撤销记录；
- `lib/bench-quarantine-store.js`：隔离账本落盘（`BENCH_QUARANTINE_LEDGER`，缺省 `~/.facet/bench-batch-quarantine.json`），append-only 原子写入，损坏账本 fail-closed（不静默重置为空）；`markBatchQuarantinedInStore` / `revokeBatchQuarantineInStore` / `getBatchQuarantineStatus` / `summarizeDomainsFromStore` 提供跨调用可查的隔离与撤销；
- `lib/bench-pipeline-client.js`：`summarizePipelineDomains` 从 `pipeline_list` 取批次并套用落盘隔离账本；
- `server/bench-ops-mcp.js`：MCP 工具 `bench_batch_quarantine` / `bench_batch_quarantine_revoke` / `bench_batch_quarantine_list` / `bench_domain_summary`；`mcp.example.json` 的 bench-ops 行显式转发 `BENCH_QUARANTINE_LEDGER`；
- 测试：`test/bench-batch-quarantine.test.mjs`（纯函数、落盘账本与 MCP 工具面）。

但 `product-blueprints/bench.yaml` 的 `us-bench-batch-quarantine` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此仍把它列为 story gap，场景证据链无法闭合。本 change 补可复跑场景判据、建立 story-evidence change 并在蓝图登记 `links.changes`，不改既有实现口径，也不把故事 `status` 手改为 verified。

## Stories

- `us-bench-batch-quarantine` — 把一次明显离群（如 rubric 配错、样例集错版）的批次标记为隔离，领域汇总自动把它排除并注明，以便一次坏批次不会长期抬歪整域指标。

## What Changes

1. `scripts/test-bench-stories.mjs` 新增 `us-bench-batch-quarantine.acc-bench-q-1` 与 `acc-bench-q-2` 两条可复跑判据：直接调用本仓真实实现 `lib/bench-batch-quarantine.js` 与 `lib/bench-quarantine-store.js`（真实临时目录落盘账本，不联网），夹具为 legal 三批（#16 满分 10/10 离群、#14 0/2、#11 1/2）+ gov 一批 + data-ontology / ontology 各一批：
   - `acc-bench-q-1`：给定离群批次 #16，标记隔离并附理由（缺理由拒绝）；`summarizeDomainsFromStore` 的 legal 域汇总批次数 3→2、通过率 0.785714→0.25、均分率 0.5→0.25、`excluded_count=1`、`excluded_batch_ids=[16]`，`quarantined[0]` 保留批次本体与隔离理由，`note` 注明「已排除隔离批次 #16」及理由，其他域汇总不受影响；`getBatchQuarantineStatus` 从落盘账本读回隔离状态与理由（批次本身与理由保持可查）；
   - `acc-bench-q-2`：对被隔离批次发起复核撤销隔离——缺复核理由被拒且状态保持 `quarantined`（撤销非静默）；附理由撤销后账本追加 `revoke` 事件（事件序列 `quarantine` → `revoke`，共 2 条，原隔离理由与撤销理由均保留），`getBatchQuarantineStatus` 读回 `reinstated`；`summarizeDomainsFromStore` 的 legal 域汇总批次数与通过率恢复为基线（0.785714）、`excluded_count=0`、`included_batch_ids=[16,14,11]`、`reinstated[0]` 含原隔离与撤销理由，`note` 注明「已恢复经复核撤销隔离的批次 #16」及撤销理由；`quarantine.active_count=0`、`reinstated_count=1`、`event_count=2`。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 声明（`us-bench-batch-quarantine.acc-bench-q-1` / `acc-bench-q-2`），target 指向 `node scripts/test-bench-stories.mjs --story us-bench-batch-quarantine --scenario <id>`，expect 为 `pass`。
3. 新增 `specs/bench-batch-quarantine-evidence/spec.md` 规格增量：锁定两场景判据口径、隔离/撤销账本行为与声明/蓝图双侧登记。
4. `product-blueprints/bench.yaml`：为 `us-bench-batch-quarantine` 登记 `links.changes: [bench-batch-quarantine-evidence]`，version 5→6、updated 2026-12-29 并追加 history v6；故事正文、验收文本与 `status: draft` 保持不变（不手改 verified）。

## 判据口径

- `node scripts/test-bench-stories.mjs --story us-bench-batch-quarantine --scenario acc-bench-q-1` → `pass us-bench-batch-quarantine.acc-bench-q-1: ...`（exit 0）。
- `node scripts/test-bench-stories.mjs --story us-bench-batch-quarantine --scenario acc-bench-q-2` → `pass us-bench-batch-quarantine.acc-bench-q-2: ...`（exit 0）。
- `node --test test/bench-batch-quarantine.test.mjs` → 全绿（8/8）。
- `node scripts/check-story-acceptance-decl.mjs bench-batch-quarantine-evidence` → `2 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → `OK — 10 story(ies), version 6`。
- `openspec validate bench-batch-quarantine-evidence --strict` → valid。

## Non-goals

- 不改 `lib/bench-batch-quarantine.js`、`lib/bench-quarantine-store.js`、`lib/bench-pipeline-client.js`、`server/bench-ops-mcp.js` 的既有实现口径；
- 不改 `product-blueprints/bench.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）与既有故事/验收正文；
- 不联网调用真实 law-bench MCP，不重复实现其他 bench 故事。

## Impact

- 测试：`scripts/test-bench-stories.mjs`（+2 条场景判据，既有 bench 场景判据保持通过）。
- 文档/规格：`openspec/changes/bench-batch-quarantine-evidence/*`、`product-blueprints/bench.yaml`（links + version 5→6 + history v6）。
