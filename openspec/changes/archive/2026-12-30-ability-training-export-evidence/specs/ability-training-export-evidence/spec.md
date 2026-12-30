# ability-training-export-evidence Specification

## Purpose

锁定 `ability-training` 蓝图 `us-ability-training-export` 两条验收场景的证据口径：固定配置下确定性导出与 split 安全、缺失观测保持 null、篡改可被 validate-export 检出；增量 merge 重算聚合块并通过校验、diff-export 输出内容级变化与 regression 规则。证据以真实上游 CLI 对 v18/v19/v19-prompt/v24 落盘产物与临时重导/合并为准，并完成 `acceptance.yaml` 与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: acc-ability-training-export-1 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-export --scenario acc-ability-training-export-1` SHALL 只读源库并在临时目录重导两次，核验确定性、split 安全、可选观测保持 null 与篡改检出。

#### Scenario: 两次导出复现相同 dataset_id/digest、group 单 split、缺失观测 null 且篡改 invalid

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-export --scenario acc-ability-training-export-1`
- **THEN** 退出 0 并输出 `pass us-ability-training-export.acc-ability-training-export-1`：两次 `export-training`（2026-12-21..29、include-incomplete、prompt/ability-v23-2、min-rows 1、transcript 50、evidence 20、generated_at 2026-12-29T13:30:00Z）得到与 v24 相同的 `dataset_id=obs-train-e2b7a74f7a2c24f2` 与 `training_rows_jsonl` digest `6160ff300b66…`；9 个 group 均为单一 split（0 跨 split）；9 行 `signals.tokens` 全为 null、cost 观测 1 行、latency 观测 9 行且与 length_profile 一致；篡改 training_rows 后 validate-export 退出 1 并报 `digest:training_rows_jsonl`，篡改 manifest counts 后退出 1 并报 `count:training_rows`

### Requirement: acc-ability-training-export-2 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-export --scenario acc-ability-training-export-2` SHALL 在临时目录执行增量 delta 导出、merge-export、validate-export 与 diff-export，核验合并后聚合块重算与回归规则触发。

#### Scenario: 增量 merge valid 且 diff 输出逐文件/split/泄漏变化，回归以非零退出与具名规则标记

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-export --scenario acc-ability-training-export-2`
- **THEN** 退出 0 并输出 `pass us-ability-training-export.acc-ability-training-export-2`：v19 base + 现场增量 delta（`--incremental-since 2026-12-29T05:45:00Z`、parent=v19）经 `merge-export --on-conflict delta` 退出 0，validate-export valid，merged counts/eligible 与 training_rows 行数一致（9）且 spawn 计数一致，counts/ability_summary/content_dedupe/training_leakage/normalized_leakage/split_coverage/split_manifest/length_profile 键存在且结构完整；diff v18→v19 给出 `eligible_rows_delta=2`、training_rows added=2、regressions=[]；v19→v19-prompt 给出 `split_changed_count>=1`、prompt 跨 split 泄漏 1→0、regressions=[]；反向 diff v19→v18 以 exit 3 标 `eligible_rows_decreased: 9 -> 7`；合成 manifest 回归 fixture（非零退出）同时给出 `eligible_rows_decreased:`、`leakage_cross_split_increased:prompt:`、`normalized_leakage_cross_split_increased:prompt:`、`new_empty_splits: validation`、`right_export_invalid:` 回归规则

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/ability-training-export-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明两条场景；`product-blueprints/ability-training.yaml` 的 `us-ability-training-export` MUST 在 `links.changes` 登记本 change 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-training-export-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 前者输出 `ability-training-export-evidence: 2 scenario declaration(s) valid`（exit 0），后者 strict 通过且故事 `status` 仍为 `draft`