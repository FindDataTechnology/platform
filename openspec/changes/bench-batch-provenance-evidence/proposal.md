---
lane: fix
stories:
  - us-bench-batch-provenance
---

# Change: bench-batch-provenance-evidence

## Why

`us-bench-batch-provenance`（每个批次带模型版本与提示词指纹）的实现已经在 2026-12-27 落地于本仓（sprint-20261227-222603 pkt-077，commit `d347b16378`）：

- `lib/bench-batch-provenance.js`：`normalizeBatchProvenance` / `readBatchProvenance` 读取批次元信息的 `model_version` 与 `prompt_fingerprint`（缺失保持 null，不猜不补）；`provenanceFingerprint` 仅在两半齐全时生成组合指纹；`provenanceComparison` 区分 same / changed / incomplete / unrecorded，同口径时 `difference_source="subject"`，不同口径时固定提示「口径已变」并置 `requires_confirmation=true`；
- `lib/bench-batch-list.js`：`normalizeBatchRow` / `listBatchGroups` 把 `model_version` 与 `prompt_fingerprint` 纳入每条批次的固定字段口径（`BATCH_FIELDS`）；
- `lib/bench-batch-compare.js`：`compareBatches` 的口径门在指纹不同（或口径记录不完整）时前置「口径已变」并置 `requires_confirmation=true`，未显式确认前 withhold 全部差异数（`unit_changes` / `unit_change_summary` / `score_distribution.delta` / 分桶 delta 全为 null）；显式传 `confirmProvenanceChange: true`（或 `confirm_provenance_change: true`）后才释放差异数且提示仍保留；
- `lib/bench-ops-client.js` 的 `compareVerdictBatches` 与 `server/bench-ops-mcp.js` 的 `bench_batch_compare` / `bench_batch_list` 已接线口径字段与确认参数；
- 测试：`test/bench-batch-provenance.test.mjs`、`test/bench-batch-compare.test.mjs`、`test/bench-batch-list.test.mjs`。

但 `product-blueprints/bench.yaml` 的 `us-bench-batch-provenance` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此仍把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：为两条 Given/When/Then 场景补可复跑判据、建立 story-evidence change 并在蓝图登记 `links.changes`，不重复实现口径记录与对比门，不改既有实现口径，也不把故事 `status` 手改为 verified。

## Stories

- `us-bench-batch-provenance` — 每批评测记录所用的模型版本与提示词指纹，结果可比对，跨批次比较时知道变了什么。

## What Changes

1. `scripts/test-bench-stories.mjs` 新增 `us-bench-batch-provenance.acc-bench-pv-1` 与 `us-bench-batch-provenance.acc-bench-pv-2` 两条可复跑判据：直接调用本仓真实实现 `lib/bench-batch-provenance.js`、`lib/bench-batch-list.js` 与 `lib/bench-batch-compare.js` 的 `compareBatches`，以知验台内核真实落盘的 `criteria_results` 形状（`criterion_id = "<namespace>/<external_key>::<checker>"`，verdict `PASS`/`FAIL`）构造同域（legal）同 rubric 的两批夹具：
   - `acc-bench-pv-1`：读取已完成批次元信息，断言 `normalizeBatchRow` / `listBatchGroups` 返回 `model_version` 与 `prompt_fingerprint`（含 `sha256:` 前缀与大小写归一），`BATCH_FIELDS` 含两口径字段；两批口径指纹相同时 `provenance.status="same"`、`difference_source="subject"`、`requires_confirmation=false`、`warning=null`，并逐单元给出差异（`legal/clause-a` 与 `legal/clause-b` 均 down）；
   - `acc-bench-pv-2`：两批 `prompt_fingerprint` 不同（或仅 `model_version` 不同）时直接 `compareBatches`，断言 `warning` 为固定提示「口径已变」、`requires_confirmation=true`、`provenance_confirmed=false`、`comparable=false`、`unit_changes=null`、`unit_change_summary=null`、`score_distribution.delta=null`、所有分桶 `delta=null`、`withheld.fields` 含 `unit_changes` 且 `confirm_with="confirm_provenance_change"`；显式传 `confirmProvenanceChange: true` 后差异数释放且「口径已变」提示仍保留。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 声明（`us-bench-batch-provenance.acc-bench-pv-1` / `acc-bench-pv-2`），target 指向 `node scripts/test-bench-stories.mjs --story us-bench-batch-provenance --scenario <id>`，expect 为 `pass`。
3. 新增 `specs/bench-batch-provenance-evidence/spec.md` 规格增量：锁定两场景判据口径、口径门行为与声明/蓝图双侧登记。
4. `product-blueprints/bench.yaml`：为 `us-bench-batch-provenance` 登记 `links.changes: [bench-batch-provenance-evidence]`，version 4→5、updated 2026-12-29 并追加 history v5；故事正文、验收文本与 `status: draft` 保持不变（不手改 verified）。

## 判据口径

- `node scripts/test-bench-stories.mjs --story us-bench-batch-provenance --scenario acc-bench-pv-1` → `pass us-bench-batch-provenance.acc-bench-pv-1: ...`（exit 0）：已完成批次元信息含 `model_version=claude-sonnet-4-5-20250929` 与归一后的 64 位 `prompt_fingerprint`；两批指纹相同时 `difference_source="subject"` 且输出逐单元差异。
- `node scripts/test-bench-stories.mjs --story us-bench-batch-provenance --scenario acc-bench-pv-2` → `pass us-bench-batch-provenance.acc-bench-pv-2: ...`（exit 0）：指纹不同批次未确认前 `warning="口径已变"`、`requires_confirmation=true`、差异数字段全为 null；显式确认后释放差异数且提示保留；`model_version` 单独变化同样过门。
- `node --test test/bench-batch-provenance.test.mjs test/bench-batch-compare.test.mjs test/bench-batch-list.test.mjs` → 全绿（`tests 24 / pass 24 / fail 0`）。
- `node scripts/check-story-acceptance-decl.mjs bench-batch-provenance-evidence` → `2 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → `OK — 10 story(ies), version 5`。
- `openspec validate bench-batch-provenance-evidence --strict` → valid。

## Non-goals

- 不改 `lib/bench-batch-provenance.js`、`lib/bench-batch-list.js`、`lib/bench-batch-compare.js`、`lib/bench-ops-client.js`、`server/bench-ops-mcp.js` 的实现与判定口径；
- 不改 `product-blueprints/bench.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）与既有故事/验收正文；
- 不重复实现批次口径记录或口径门，不改其他 bench 故事或既有 change，不在本轮重跑生产评测或联网调用 law-bench。

## Impact

- 测试：`scripts/test-bench-stories.mjs`（+2 条场景判据，原 4 条 bench 场景保持通过）。
- 文档/规格：`openspec/changes/bench-batch-provenance-evidence/*`、`product-blueprints/bench.yaml`（links + version 4→5 + history v5）。