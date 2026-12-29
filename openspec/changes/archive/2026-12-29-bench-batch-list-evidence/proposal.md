---
lane: fix
stories:
  - us-bench-batch-list
---

# Change: bench-batch-list-evidence

## Why

`us-bench-batch-list`（列出三域评测批次，按域分组说明覆盖）的实现已在本仓落地：`lib/bench-batch-list.js` 提供纯函数 `listBatchGroups` / `normalizeBatchRow` / `filterBatchesByDomain` / `normalizeDomainFilter`（固定字段集 `BATCH_FIELDS`、三域分组 `legal` / `gov` / `ontology`、`data-ontology` 活键归一 `ontology`、无 `domain` 的行进 `unassigned` 不猜域、非法筛选 fail-closed）；`lib/bench-pipeline-client.js` 的 `listPipelineBatches` 经知验台 MCP `pipeline_list` 取数后交给它分组；`server/bench-ops-mcp.js` 暴露 `bench_batch_list` 工具。单测 `test/bench-batch-list.test.mjs` 与 `test/bench-pipeline-client.test.mjs` 已覆盖倒序、字段口径、三域分组/筛选与错误信封；`test/fixtures/bench/pipeline-list-2026-12-27.json` 保存了带日期的真实只读回执（6 条 sale 批次，无 `domain` 字段）；`test/fixtures/bench/ruler-list-by-domain-2026-12-28.json` 另存 2026-12-28 只读回执复核同一行形状。

但 `product-blueprints/bench.yaml` 的 `us-bench-batch-list` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描（`lib/goal-loop-scanner.js`）因此仍把它列为 story gap（`linked changes: (none)`、`无活跃/已归档载体 change（acceptance 2 条）`）；`scripts/test-bench-stories.mjs` 此前也没有该故事的两条场景判据。

本 change 只做验收收口：为两条 Given/When/Then 场景补可复跑判据、建立 story-evidence change 并登记 `links.changes`，不重复实现批次列表与分组，不改既有实现口径，也不把故事 `status` 手改为 verified。

## Stories

- `us-bench-batch-list` — 评测与研究者看到最近的评测批次列表，按法律/政务/数据本体三域分组，每批给出 contract_type、rubric_name、score、n_passed、n_criteria，一眼看清三域评测进度。

## What Changes

1. `scripts/test-bench-stories.mjs` 新增 `us-bench-batch-list.acc-bench-batch-1` 与 `us-bench-batch-list.acc-bench-batch-2` 两条可复跑判据：经 `lib/bench-pipeline-client.js` 的真实客户端 `listPipelineBatches` 走完整 MCP 握手（initialize → notifications/initialized → tools/call `pipeline_list`，脚本化传输，不联网），由 `lib/bench-batch-list.js` 的 `listBatchGroups` 产出分组视图：
   - `acc-bench-batch-1`：以 2026-12-27 实读知验台 MCP `pipeline_list` 回执（6 条 sale 批次，`captured_at=2026-12-27T15:36:37.053Z`，无 `domain` 字段）驱动 → 断言实际调用 `pipeline_list(limit=20)`、6 条按 `created_at` 倒序（`#6→#1`）、每条含 `id / contract_type / rubric_name / score / max_score / n_passed / n_criteria / domain` 8 个验收字段与一致字段集（`BATCH_FIELDS`），分数/判据字段原样保留（`#6` 为 0/1/0/0，`#5` 为 1/1/2/2），实读行无 `domain` 时如实为 `null` 且 6 条全部进 `unassigned`、三域分组仍可见且计数为 0（不猜域）；再以实读行形状派生的带 `domain` 三域行断言仍按时间倒序（`14→12→11→13→15`）且 `domain` 归一为 `legal / gov / ontology`（`data-ontology` → `ontology`）。
   - `acc-bench-batch-2`：以含 `domain` 的三域行驱动 → 断言三域分组 `legal / gov / ontology`（标签 法律/政务/数据本体）批次数 `2 / 1 / 2`、每批字段集与分组 `fields` 一致（字段口径一致）、组内时间倒序与 `latest_id/latest_at`、覆盖计数 `{total:5, assigned:5, unassigned:0, by_domain:{legal:2,gov:1,ontology:2}}`；按 `domain=legal / gov / ontology` 逐一筛选各只留本域批次（`legal [14,11]`、`gov [12]`、`ontology [13,15]`）且其他域计数为 0、字段集一致；`data-ontology` 活键筛选归一 `ontology` 命中同一批；非法 `domain=finance` 抛 `RangeError` 且在发起 MCP 调用前拒绝（调用计数不变）。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明（`us-bench-batch-list.acc-bench-batch-1` / `acc-bench-batch-2`），target 指向 `node scripts/test-bench-stories.mjs --story us-bench-batch-list --scenario <id>`，expect 为 `pass`。
3. 新增 `specs/bench-batch-list-evidence/spec.md` 规格增量：锁定两场景判据口径与声明/蓝图双侧登记。
4. `product-blueprints/bench.yaml`：为 `us-bench-batch-list` 登记 `links.changes: [bench-batch-list-evidence]`，version 10→11、updated 2026-12-29 并追加 history v11；故事正文、验收文本与 `status: draft` 保持不变（不手改 verified）。

## 判据口径

- `node scripts/test-bench-stories.mjs --story us-bench-batch-list --scenario acc-bench-batch-1` → `pass us-bench-batch-list.acc-bench-batch-1: ...`（exit 0）：2026-12-27 实读 `pipeline_list` 6 条经真实客户端按 `created_at` 倒序返回（`#6→#1`），每条含 8 个验收字段（实读行无 `domain` 如实 `null`、6 条进 `unassigned` 不猜域）；带 `domain` 的三域行按时间倒序且 `domain` 归一 `legal / gov / ontology`。
- `node scripts/test-bench-stories.mjs --story us-bench-batch-list --scenario acc-bench-batch-2` → `pass us-bench-batch-list.acc-bench-batch-2: ...`（exit 0）：三域分组各见（`legal 2 / gov 1 / ontology 2`，字段集一致）；按 `legal / gov / ontology` 筛选各只留本域且其他域为 0，`data-ontology` 归一 `ontology`；非法 `domain` 在发起 MCP 调用前拒绝。
- `node --test test/bench-batch-list.test.mjs test/bench-pipeline-client.test.mjs` → 全绿。
- `node scripts/check-story-acceptance-decl.mjs bench-batch-list-evidence` → `2 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → `OK — 10 story(ies), version 11`。
- `openspec validate bench-batch-list-evidence --strict` → valid。

## 诚实边界

- 2026-12-27 实读 `pipeline_list` 6 条回执均无 `domain` 字段，2026-12-28 只读回执复核同一行形状；三域带 `domain` 的行是实读行形状派生夹具，不是新的真实回执。上游哪天在 `pipeline_list` 行里落 `domain` 后，应以新的带日期回执复核本判据，故事 `status` 由 Tide gate/verdict 按场景证据结算（本 change 保持 `draft`）。

## Non-goals

- 不改 `lib/bench-batch-list.js`、`lib/bench-pipeline-client.js`、`server/bench-ops-mcp.js` 的实现与判定口径；
- 不改 `product-blueprints/bench.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）与既有故事/验收正文；
- 不联网调用真实知验台 MCP，不伪造带 `domain` 的真实回执，不重复实现其他 bench 故事。

## Impact

- 测试：`scripts/test-bench-stories.mjs`（+2 条场景判据，其余 bench 故事判据保持通过）。
- 文档/规格：`openspec/changes/bench-batch-list-evidence/*`、`product-blueprints/bench.yaml`（links + version 10→11 + history v11）。