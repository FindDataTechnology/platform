# bench-verdict-export-evidence Specification

## Purpose

锁定 bench 蓝图 `us-bench-verdict-export` 的故事证据口径：以本仓 `lib/bench-verdict-export.js` 与 `lib/bench-verdict-export-store.js` 的真实执行结果（含真实临时目录落盘并读回机读产物）为证据源，判定「已完成批次（含逐条判定）导出后产物含逐条判定与总判定，总判定与逐条聚合规则一致」与「含隔离条目的批次导出后隔离条目单独成节并注明原因、不混入通过率分母」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 已完成批次导出含逐条判定与总判定，总判定按逐条聚合规则计算

`buildVerdictExport` SHALL 产出 schema `bench-verdict-export/v1` 的机读文档：`items[]` 保留逐条判定（`criterion_id` / 归一化 `verdict` / `verdict_raw` / `reasoning`），`overall` 由逐条聚合计算并写入 `verdict_source="aggregated_from_items"`、`counts`、`n_passed`、`n_criteria`、`pass_rate`、`denominator_rule` 与 `aggregation_rule`。报告 `outcome` 仅保留在 `reported_outcome`，不一致时 `matches_reported=false` 并写入 `warnings`；缺逐条判定 fail closed（`ITEMS_REQUIRED`）；产物可原子落盘并读回。

#### Scenario: 已完成批次导出逐条与总判定且与聚合规则一致（acc-bench-ve-1）

- **GIVEN** 已完成批次 41（legal 域，逐条判定 3 PASS / 1 FAIL，报告 `outcome=fail`）
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-verdict-export --scenario acc-bench-ve-1`
- **THEN** 退出 0 并输出 `pass us-bench-verdict-export.acc-bench-ve-1`：产物 `schema=bench-verdict-export/v1`，`items` 4 条逐条判定与理由齐全（`["pass","pass","pass","fail"]`、末条 `reasoning=缺签约主体`），`overall.verdict=fail`、`counts={pass:3,fail:1,invalid:0,other:0}`、`n_passed=3`、`n_criteria=4`、`pass_rate=0.75`、`matches_reported=true`；`denominator_rule` 为 `n_criteria = pass + fail + other (invalid and quarantined entries excluded)`，`aggregation_rule` 规定任一非隔离条目 FAIL/other 为 `fail`、存在 INVALID 或无有效判定为 `inconclusive`、仅全部有效条目 PASS 为 `pass`；真实落盘文件经 `readVerdictExportFile` 读回后逐条与总判定保持一致

### Requirement: 隔离条目单独成节并注明原因，不混入通过率分母

含隔离条目的批次导出时，条目级隔离与隔离账本批次级隔离 MUST 进入 `quarantined` 节并逐条注明非空 `reason`、`quarantine_scope` 与 `verdict_raw`，MUST NOT 出现在 `items`、`overall.counts` 与 `n_criteria` 分母中；缺原因 MUST fail closed（`QUARANTINE_REASON_REQUIRED`）；批次级整批隔离时 `n_criteria=0`、`pass_rate=null`、`overall.verdict=inconclusive`。

#### Scenario: 隔离条目单列注明原因且不进通过率分母（acc-bench-ve-2）

- **GIVEN** 批次 42（2 条 PASS + 1 条 `quarantined: true` 且附原因的 FAIL 条目 c3）与批次级隔离账本中的批次 43
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-verdict-export --scenario acc-bench-ve-2`
- **THEN** 退出 0 并输出 `pass us-bench-verdict-export.acc-bench-ve-2`：批次 42 的 `quarantined.count=1`、`excluded_from_denominator=true`，c3 只在 `quarantined.items` 中且注明原因「样例集错版：该判据不在本次评测口径内」与 `verdict_raw=FAIL`、`quarantine_scope=item`；`items` 仅 `[c1,c2]`，`overall.counts={pass:2,fail:0,invalid:0,other:0}`、`n_criteria=2`、`pass_rate=1`、`overall.verdict=pass`、`n_quarantined=1`；缺原因的隔离条目触发 `QUARANTINE_REASON_REQUIRED`；批次 43 经隔离账本整批进入隔离节（`quarantine_scope=batch`、`batch_quarantine.status=quarantined`、`excluded_from_pass_rate=true`）且 `n_criteria=0` → `overall.verdict=inconclusive`

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/bench-verdict-export-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/bench.yaml` 的 `us-bench-verdict-export` MUST 在 `links.changes` 登记 `bench-verdict-export-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs bench-verdict-export-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml`
- **THEN** 前者输出 `bench-verdict-export-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/bench.yaml: OK — 10 story(ies), version 8`（exit 0）