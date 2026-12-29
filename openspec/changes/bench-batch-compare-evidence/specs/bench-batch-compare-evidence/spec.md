# bench-batch-compare-evidence Specification

## Purpose

锁定 bench 蓝图 `us-bench-batch-compare` 的故事证据口径：以本仓 `lib/bench-batch-compare.js` 的 `compareBatches` 真实执行结果为证据源，判定「同域两批返回 rubric 版本与得分分布对照、跨版本明确标注不可直接比」与「同版本逐单元列出分数差和变化方向、不用单一总分掩盖结构差异」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 批次对照返回 rubric 版本与得分分布对照且跨版本标注不可直接比

`compareBatches(left, right)` SHALL 返回两批的 `rubric_versions`（`same` 与 `left`/`right` 的 rubric 身份及 digest）与 `score_distribution`（每批分桶计数、均分率与判定计数，以及逐桶 `left`/`right`/`delta` 对照）；同一领域两批 rubric 版本不同时 MUST 置 `comparable=false`、`warning` 为固定提示语「跨版本，分数不可直接比」、`unit_changes=null`，不得把两把 rubric 量出的分数当涨跌给出逐单元差值。

#### Scenario: 同域跨版本两批发起对照（acc-bench-cmp-1）

- **GIVEN** 同域 `legal` 两个时间点（2026-12-20 / 2026-12-22）的批次，`ruler_digest` 不同（`a…64` / `b…64`），逐单元 `criteria_results` 形状为 `<namespace>/<external_key>::<checker>` 与 `PASS`/`FAIL`
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-batch-compare --scenario acc-bench-cmp-1`
- **THEN** 退出 0 并输出 `pass us-bench-batch-compare.acc-bench-cmp-1`：`rubric_versions.same=false` 且两批 digest 与标签均在；6 桶得分分布与判定计数对照返回（左批 mean 0.75 / pass 3 / fail 1，右批 mean 0.25 / pass 1 / fail 3，满桶 delta -1、零桶 delta +1）；`comparable=false`、`warning="跨版本，分数不可直接比"`、`unit_changes=null`

### Requirement: 同版本两批逐单元列出分数差与变化方向

当两批 rubric 版本相同且同域时，`compareBatches` SHALL 置 `comparable=true` 并在 `unit_changes` 中逐单元列出 `left`/`right` 得分与 `delta_score`/`delta_ratio`/`direction`（`up` / `down` / `same` / `added` / `removed`），并给出 `unit_change_summary` 方向计数；两批总分或分布相同时 MUST 仍保留逐单元差异，不得用单一总分掩盖结构差异。

#### Scenario: 同版本两批总分相同仍逐单元可见结构差异（acc-bench-cmp-2）

- **GIVEN** 同域 `legal` 两个时间点、相同 rubric 版本（同一 `ruler_digest`）的两批，两批总分与得分分布完全相同（mean 0.625、pass 5/8、分桶一致）
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-batch-compare --scenario acc-bench-cmp-2`
- **THEN** 退出 0 并输出 `pass us-bench-batch-compare.acc-bench-cmp-2`：`comparable=true`、`warning=null`、`score_distribution.delta.mean_ratio=0`；`unit_changes` 列出 4 个单元且 `legal/unit-a` 为 `delta_score=-1`/`delta_ratio=-0.5`/`direction="down"`、`legal/unit-b` 为 `+1`/`+0.5`/`up`、`legal/unit-c` 与 `legal/unit-d` 均为 `0`/`0`/`same`；`unit_change_summary={up:1, down:1, same:2, added:0, removed:0, total:4}`

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/bench-batch-compare-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/bench.yaml` 的 `us-bench-batch-compare` MUST 在 `links.changes` 登记 `bench-batch-compare-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs bench-batch-compare-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml`
- **THEN** 前者输出 `bench-batch-compare-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/bench.yaml: OK — 10 story(ies), version 10`（exit 0）