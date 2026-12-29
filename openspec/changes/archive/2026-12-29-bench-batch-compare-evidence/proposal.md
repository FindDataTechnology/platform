---
lane: fix
stories:
  - us-bench-batch-compare
---

# Change: bench-batch-compare-evidence

## Why

`us-bench-batch-compare`（两批评测结果可对照）的实现已在本仓落地：`lib/bench-batch-compare.js` 提供纯函数 `compareBatches` / `normalizeBatch` / `sameRubricVersion`，`lib/bench-ops-client.js` 的 `compareVerdictBatches` 读两批 verdict 后交给它对照，`server/bench-ops-mcp.js` 暴露 `bench_batch_compare` 工具；单测 `test/bench-batch-compare.test.mjs` 与 `test/bench-batch-provenance.test.mjs` 已覆盖跨版本、同版本逐单元、added/removed、invalid 分母、口径门等分支，`scripts/test-bench-ops-client.mjs` 覆盖客户端与 MCP 工具路径。

但 `product-blueprints/bench.yaml` 的 `us-bench-batch-compare` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描（`lib/goal-loop-scanner.js`）因此仍把它列为 story gap（`linked changes: (none)`、`无活跃/已归档载体 change（acceptance 2 条）`）；`scripts/test-bench-stories.mjs` 此前也没有该故事的两条场景判据。

本 change 只做验收收口：为两条 Given/When/Then 场景补可复跑判据、建立 story-evidence change 并登记 `links.changes`，不重复实现批次对照、不改既有实现口径，也不把故事 `status` 手改为 verified。

## Stories

- `us-bench-batch-compare` — 评测负责人指定两个批次，对照其 rubric 版本、得分分布与逐单元变化，模型或 rubric 变更的效果是比出来的。

## What Changes

1. `scripts/test-bench-stories.mjs` 新增 `us-bench-batch-compare.acc-bench-cmp-1` 与 `us-bench-batch-compare.acc-bench-cmp-2` 两条可复跑判据：直接调用 `lib/bench-batch-compare.js` 的 `compareBatches`，以知验台内核真实落盘的 `criteria_results` 形状（`criterion_id = "<namespace>/<external_key>::<checker>"`，verdict `PASS`/`FAIL`）构造同域（legal）两个时间点的批次夹具：
   - `acc-bench-cmp-1`：两批 `ruler_digest` 不同 → 断言 `rubric_versions.same=false`、两批 digest/标签与 6 桶得分分布/均分率/判定计数对照均在（左批 mean 0.75 / pass 3 / fail 1，右批 mean 0.25 / pass 1 / fail 3，满桶 delta -1、零桶 delta +1），`comparable=false`、`warning="跨版本，分数不可直接比"` 且 `unit_changes=null`；
   - `acc-bench-cmp-2`：rubric 版本相同 → 两批总分与分布完全相同（mean 0.625、pass 5/8、分桶一致、`score_distribution.delta.mean_ratio=0`）仍断言逐单元列出 `legal/unit-a` 跌（-1 / -0.5 / down）、`legal/unit-b` 涨（+1 / +0.5 / up）、`legal/unit-c` / `legal/unit-d` 持平（0 / 0 / same）及 `unit_change_summary={up:1, down:1, same:2, added:0, removed:0, total:4}`，`comparable=true`、无 warning。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明（`us-bench-batch-compare.acc-bench-cmp-1` / `acc-bench-cmp-2`），target 指向 `node scripts/test-bench-stories.mjs --story us-bench-batch-compare --scenario <id>`，expect 为 `pass`。
3. 新增 `specs/bench-batch-compare-evidence/spec.md` 规格增量：锁定两场景判据口径与声明/蓝图双侧登记。
4. `product-blueprints/bench.yaml`：为 `us-bench-batch-compare` 登记 `links.changes: [bench-batch-compare-evidence]`，version 9→10、updated 2026-12-29 并追加 history v10；故事正文、验收文本与 `status: draft` 保持不变（不手改 verified）。

## 判据口径

- `node scripts/test-bench-stories.mjs --story us-bench-batch-compare --scenario acc-bench-cmp-1` → `pass us-bench-batch-compare.acc-bench-cmp-1: ...`（exit 0）：同域跨版本两批返回 rubric 版本（`same=false`，两批 digest 均在）与 6 桶得分分布对照（左批 mean 0.75 / pass 3，右批 mean 0.25 / pass 1，满桶 delta -1、零桶 delta +1），并标注「跨版本，分数不可直接比」且 `unit_changes=null`。
- `node scripts/test-bench-stories.mjs --story us-bench-batch-compare --scenario acc-bench-cmp-2` → `pass us-bench-batch-compare.acc-bench-cmp-2: ...`（exit 0）：同版本两批总分与分布相同（mean 0.625、pass 5/8、分桶 delta 全 0）仍逐单元列出 `legal/unit-a` 跌（-1 / -0.5 / down）、`legal/unit-b` 涨（+1 / +0.5 / up）、`legal/unit-c` / `legal/unit-d` 持平（same），汇总 `{up:1, down:1, same:2, added:0, removed:0, total:4}`。
- `node --test test/bench-batch-compare.test.mjs test/bench-batch-provenance.test.mjs` → 全绿。
- `node --test scripts/test-bench-ops-client.mjs` → 全绿（含 `compareVerdictBatches` 与 `bench_batch_compare` MCP 工具路径）。
- `node scripts/check-story-acceptance-decl.mjs bench-batch-compare-evidence` → `2 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → `OK — 10 story(ies), version 10`。
- `openspec validate bench-batch-compare-evidence --strict` → valid。

## Non-goals

- 不改 `lib/bench-batch-compare.js`、`lib/bench-batch-provenance.js`、`lib/bench-ops-client.js`、`server/bench-ops-mcp.js` 的实现与判定口径；
- 不改 `product-blueprints/bench.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）与既有故事/验收正文；
- 不联网调用真实知验台 verdict 读面，不伪造带日期的真实评测回执，不重复实现其他 bench 故事。

## Impact

- 测试：`scripts/test-bench-stories.mjs`（+2 条场景判据，其余 bench 故事判据保持通过）。
- 文档/规格：`openspec/changes/bench-batch-compare-evidence/*`、`product-blueprints/bench.yaml`（links + version 9→10 + history v10）。