# bench-batch-list-evidence Specification

## Purpose

锁定 bench 蓝图 `us-bench-batch-list` 的故事证据口径：以本仓 `lib/bench-pipeline-client.js` 的 `listPipelineBatches`（经知验台 MCP `pipeline_list`）与 `lib/bench-batch-list.js` 的 `listBatchGroups` 真实执行结果为证据源，判定「调 pipeline_list 返回按时间倒序的批次列表，每条含 id / contract_type / rubric_name / score / max_score / n_passed / n_criteria / domain 标识」与「按 domain=legal / gov / ontology 筛选时三域批次各自分组可见、字段口径一致」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: pipeline_list 批次按时间倒序返回且每条含固定字段集（含 domain 不猜域）

`listPipelineBatches({ limit }, opts)` SHALL 经 MCP 握手调用知验台工具 `pipeline_list`，把返回行交给 `listBatchGroups` 归一为固定字段集 `BATCH_FIELDS`：每条 MUST 含 `id`、`contract_type`、`rubric_name`、`score`、`max_score`、`n_passed`、`n_criteria`、`domain` 八个验收字段，并按 `created_at` 倒序（时间相同或缺失时按数字 id 倒序）。上游行没有 `domain` 字段时 MUST 如实保留 `domain=null` 并归入 `unassigned`，不得猜域或塞进任一域分组；行内带 `domain`（含活键 `data-ontology`）时 MUST 归一为 `legal / gov / ontology`。

#### Scenario: 2026-12-27 实读 pipeline_list 回执驱动批次列表（acc-bench-batch-1）

- **GIVEN** `market-catalog.json` 已登记驻知验台 MCP（zhiyantai），且 `test/fixtures/bench/pipeline-list-2026-12-27.json` 保存 2026-12-27 实读 `pipeline_list` 回执（6 条 sale 批次，`captured_at=2026-12-27T15:36:37.053Z`，无 `domain` 字段）；另有在实读行形状上补 `domain` 的三域行夹具
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-batch-list --scenario acc-bench-batch-1`
- **THEN** 退出 0 并输出 `pass us-bench-batch-list.acc-bench-batch-1`：实际调用 `pipeline_list(limit=20)`；实读 6 条按时间倒序 `[6, 5, 4, 3, 2, 1]`，每条含 8 个验收字段与一致字段集（分数/判据原样保留），实读行无 `domain` 时 `domain=null` 且 6 条进 `unassigned`、三域分组仍可见且计数为 0；三域行按时间倒序 `[14, 12, 11, 13, 15]` 且 `domain` 归一为 `legal / gov / ontology`（`data-ontology` → `ontology`）

### Requirement: 三域批次分组可见、按 domain 筛选字段口径一致

`listBatchGroups` SHALL 始终返回 `legal / gov / ontology` 三个分组（顺序固定、各带中文字段标签与一致 `fields`），每组批次 MUST 与组 `domain` 一致且字段集相同；按 `domain=legal / gov / ontology` 筛选时 MUST 只保留该域批次且其他域计数为 0（仍可见）、`data-ontology` 活键 MUST 归一 `ontology`；未知 `domain` MUST 在发起任何 MCP 调用前抛 `RangeError`（fail-closed，不返回假空表）。

#### Scenario: 三域各自分组并按 domain 筛选一致（acc-bench-batch-2）

- **GIVEN** `pipeline_list` 返回的批次行含 `domain` 字段（`legal` / `gov` / `data-ontology` / `ontology`），共 5 条三域行夹具
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-batch-list --scenario acc-bench-batch-2`
- **THEN** 退出 0 并输出 `pass us-bench-batch-list.acc-bench-batch-2`：分组顺序 `legal / gov / ontology`、标签 `法律 / 政务 / 数据本体`、批次数 `[2, 1, 2]`、覆盖计数 `{total:5, assigned:5, unassigned:0, by_domain:{legal:2, gov:1, ontology:2}}`；每组与每批字段集均为 `BATCH_FIELDS`；按 `legal / gov / ontology` 筛选分别只留 `[14,11] / [12] / [13,15]` 且其他域计数 0、字段集一致；`data-ontology` 筛选归一 `ontology` 命中 `[13,15]`；非法 `domain=finance` 抛 `RangeError` 且未发起 MCP 调用

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/bench-batch-list-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/bench.yaml` 的 `us-bench-batch-list` MUST 在 `links.changes` 登记 `bench-batch-list-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs bench-batch-list-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml`
- **THEN** 前者输出 `bench-batch-list-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/bench.yaml: OK — 10 story(ies), version 11`（exit 0）