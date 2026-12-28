# bench-batch-provenance-evidence Specification

## Purpose

锁定 bench 蓝图 `us-bench-batch-provenance` 的故事证据口径：以本仓 `lib/bench-batch-provenance.js`、`lib/bench-batch-list.js` 与 `lib/bench-batch-compare.js` 的真实执行结果为证据源，判定「已完成的评测批次元信息含模型版本与提示词指纹，两批指纹相同时结果差异必来自被测对象」与「两个指纹不同的批次请求直接对比时前置提示「口径已变」并要求显式确认，不静默出差异数」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 已完成批次元信息含模型版本与提示词指纹，同指纹时差异归属被测对象

每个已完成评测批次的元信息 SHALL 含 `model_version` 与 `prompt_fingerprint` 两项口径字段（`BATCH_FIELDS` 收录，`normalizeBatchRow` / `listBatchGroups` 读面返回；缺失保持 null 不猜不补，`sha256:` 前缀与十六进制大小写归一）；两批口径指纹完整且相同时，`compareBatches` MUST 置 `provenance.status="same"`、`provenance.same=true`、`difference_source="subject"`、`requires_confirmation=false`、`warning=null`，并照常给出逐单元差异，使差异只能归因于被测对象。

#### Scenario: 读取已完成批次元信息并对照同指纹两批

- **GIVEN** 同域 `legal`、同 rubric 的两个已完成批次，元信息均记录 `model_version=claude-sonnet-4-5-20250929` 与同一 64 位 `prompt_fingerprint`（左批带 `sha256:` 前缀大写原样，应归一），逐单元 `criteria_results` 形状为 `<namespace>/<external_key>::<checker>` 与 `PASS`/`FAIL`
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-batch-provenance --scenario acc-bench-pv-1`
- **THEN** 退出 0 并输出 `pass us-bench-batch-provenance.acc-bench-pv-1`：`BATCH_FIELDS` 含 `model_version` / `prompt_fingerprint`；`normalizeBatchRow` 与 `listBatchGroups` 返回的 `model_version` 与归一后的 `prompt_fingerprint` 齐全；两批对照 `provenance.status="same"`、`difference_source="subject"`、`requires_confirmation=false`、`warning=null`，两侧批次元信息均含两口径字段，`unit_changes` 列出 2 个单元且方向均为 `down`

### Requirement: 指纹不同的批次直接对比前置「口径已变」并要求显式确认，不静默出差异数

两批 `model_version` 或 `prompt_fingerprint` 不同（组合指纹不同）时，`compareBatches` SHALL 在结果前置固定提示「口径已变」、置 `requires_confirmation=true`、`provenance_confirmed=false`、`comparable=false`，并在显式确认前 MUST 将全部差异数字段置空（`unit_changes=null`、`unit_change_summary=null`、`score_distribution.delta=null`、所有分桶 `delta=null`），同时通过 `withheld` 声明被扣留字段与确认参数 `confirm_provenance_change`；调用方显式传 `confirmProvenanceChange: true`（或 `confirm_provenance_change: true`）后才释放差异数，且「口径已变」提示 MUST 继续保留在结果中。

#### Scenario: 两个指纹不同的批次请求直接对比

- **GIVEN** 同域 `legal`、同 rubric 的两个已完成批次，`prompt_fingerprint` 不同（或仅 `model_version` 不同）
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-batch-provenance --scenario acc-bench-pv-2`
- **THEN** 退出 0 并输出 `pass us-bench-batch-provenance.acc-bench-pv-2`：未确认时 `warning="口径已变"`（前置）、`requires_confirmation=true`、`provenance_confirmed=false`、`provenance.status="changed"`、`changed_fields=["prompt_fingerprint"]`、`comparable=false`、`unit_changes=null`、`unit_change_summary=null`、`score_distribution.delta=null`、分桶 `delta` 全 null、`withheld.fields` 含 `unit_changes` 且 `confirm_with="confirm_provenance_change"`；显式确认后 `warning` 仍为「口径已变」、`provenance_confirmed=true`、`comparable=true` 且释放逐单元与分布差异数；仅 `model_version` 变化时同样 `requires_confirmation=true` 且 `unit_changes=null`

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/bench-batch-provenance-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/bench.yaml` 的 `us-bench-batch-provenance` MUST 在 `links.changes` 登记 `bench-batch-provenance-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs bench-batch-provenance-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml`
- **THEN** 前者输出 `bench-batch-provenance-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/bench.yaml: OK — 10 story(ies), version 5`（exit 0）