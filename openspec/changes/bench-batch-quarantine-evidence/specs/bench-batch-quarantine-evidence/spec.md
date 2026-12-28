# bench-batch-quarantine-evidence Specification

## Purpose

锁定 bench 蓝图 `us-bench-batch-quarantine` 的故事证据口径：以本仓 `lib/bench-batch-quarantine.js` 与 `lib/bench-quarantine-store.js` 的真实执行结果（含真实落盘隔离账本）为证据源，判定「离群批次标记隔离并附理由后，该域汇总数字不再含它，批次本身与隔离理由保持可查」与「对被隔离批次发起复核撤销隔离后，撤销有记录，汇总数字恢复含该批，撤销非静默」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 离群批次标记隔离并附理由后，该域汇总排除它且批次与理由可查

离群批次 MUST 以非空理由标记隔离（缺理由拒绝、重复隔离拒绝）；隔离事件 SHALL 追加写入 append-only 隔离账本（落盘可跨调用读取）。领域汇总（`summarizeBenchDomains` / `summarizeDomainsFromStore`）MUST 自动把隔离中的批次从该域数字（`batch_count` / `n_passed` / `n_criteria` / `pass_rate` / `score` / `max_score` / `score_rate` / `mean_score_ratio`）排除，并在 `excluded_count`、`excluded_batch_ids`、`quarantined[].batch`、`quarantined[].reason` 与 `note` 中注明；批次本体与隔离理由 MUST 保持可查（`quarantined` 明细与账本状态），其他域汇总不受影响。

#### Scenario: 标记隔离并附理由后领域汇总排除该批

- **GIVEN** legal 域三批（#16 满分 10/10 离群、#14 0/2、#11 1/2）+ gov 一批 + data-ontology / ontology 各一批，pipeline_list 行形状
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-batch-quarantine --scenario acc-bench-q-1`
- **THEN** 退出 0 并输出 `pass us-bench-batch-quarantine.acc-bench-q-1`：缺理由隔离被拒（`REASON_REQUIRED`）；隔离 #16 后 legal 域 `batch_count=2`、`n_passed=1`、`n_criteria=4`、`pass_rate=0.25`、`mean_score_ratio=0.25`、`excluded_count=1`、`excluded_batch_ids=[16]`；`quarantined[0].batch.id=16` 且 `reason` 为隔离理由，`note` 含「已排除隔离批次 #16」与理由；`getBatchQuarantineStatus(16)` 从落盘账本读回 `quarantined=true` 与隔离理由；gov 域汇总与基线一致

### Requirement: 复核撤销隔离需附理由、入账且汇总恢复含该批（撤销非静默）

对被隔离批次的复核撤销 MUST 附非空复核理由（缺理由拒绝且不改变账本状态）；撤销事件 SHALL 追加写入 append-only 隔离账本（原隔离事件与撤销事件均保留），记录原隔离理由与撤销理由。撤销后领域汇总 MUST 恢复包含该批（数字与隔离前基线一致），并在 `reinstated[]` 与 `note` 中注明恢复事实、原隔离理由与撤销记录，`quarantine` 账本视图显示事件数增加、活跃隔离数下降且恢复批次数上升。

#### Scenario: 复核撤销隔离后汇总数字恢复且撤销有记录

- **GIVEN** legal 域三批中 #16 已被附理由隔离并写入落盘账本，当前 legal 域汇总排除该批
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-batch-quarantine --scenario acc-bench-q-2`
- **THEN** 退出 0 并输出 `pass us-bench-batch-quarantine.acc-bench-q-2`：缺理由撤销被拒（`REASON_REQUIRED`）且状态仍为 `quarantined`；附理由撤销后账本事件为 `quarantine → revoke`（2 条），`status=reinstated`，原隔离理由与撤销理由均保留且落盘可查；legal 域汇总 `batch_count` 与 `pass_rate=0.785714` 恢复基线、`excluded_count=0`、`included_batch_ids=[16,14,11]`，`reinstated[0].batch.id=16` 且 `revocation_reason` 为撤销理由，`note` 含「已恢复经复核撤销隔离的批次 #16」与撤销理由；`quarantine.active_count=0`、`reinstated_count=1`、`event_count=2`

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/bench-batch-quarantine-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/bench.yaml` 的 `us-bench-batch-quarantine` MUST 在 `links.changes` 登记 `bench-batch-quarantine-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs bench-batch-quarantine-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml`
- **THEN** 前者输出 `bench-batch-quarantine-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/bench.yaml: OK — 10 story(ies), version 6`（exit 0）
