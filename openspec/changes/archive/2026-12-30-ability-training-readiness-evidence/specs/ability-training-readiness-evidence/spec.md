# ability-training-readiness-evidence Specification

## Purpose

锁定 `ability-training` 蓝图 `us-ability-training-readiness` 两条验收场景的证据口径：显式 preset 门禁与具名 blocker、--require-ready 打包拒绝/接受、包内自描述与 package_id 复算；未开放 token usage 时可选观测 informational 不阻塞 ready，index-exports 只读汇总且不改写历史产物。证据以上游 CLI 对 v19/v24 真实落盘产物与临时输出目录为准，并完成 `acceptance.yaml` 与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: acc-ability-training-readiness-1 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-readiness --scenario acc-ability-training-readiness-1` SHALL 核验 sft-ready/strict 门禁、--require-ready 拒绝 blocked 导出、接受 ready 导出并复算包校验。

#### Scenario: 显式 preset 分档、blocked 拒绝打包、ready 包可复算且篡改 package_id 被检出

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-readiness --scenario acc-ability-training-readiness-1`
- **THEN** 退出 0 并输出 `pass us-ability-training-readiness.acc-ability-training-readiness-1`：v24 `assess-export --preset sft-ready` 退出 0 且 status=ready/ready=true/failed_blockers=[]；`--preset strict` 退出 1 且 blocked，failed_blockers 含 `eligible_rows_minimum` 与 `split_minimum_rows`；v19 `sft-ready` 退出 1 且 blocked，failed_blockers 含 `split_minimum_rows`、`cross_split_leakage`、`cross_split_normalized_leakage`；`package-export --dir v19 --require-ready` 非零退出、输出 not training-ready 且不产出目录；`package-export --dir v24 --require-ready` 退出 0，重打包 package_id=`obs-pkg-2da2df50bb509089` 与既有 v24 包一致，splits/sft/agentic 逐 split 行数 5/1/3，validate-package 退出 0 且 `package_id_recomputes`、`length_profile_reconciles`、`normalized_leakage_reconciles`、`readiness_block_valid`、`counts_by_split_reconciles` 全部 ok=true；反证篡改 manifest `package_id` 后 validate-package 退出 1，failed_checks 含 `package_id_recomputes` 与 `dataset_card_package_id`

### Requirement: acc-ability-training-readiness-2 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-readiness --scenario acc-ability-training-readiness-2` SHALL 核验 token usage 缺失仅 informational 且不阻塞 ready、不估算/不换算积分，并核验 index-exports 只读汇总。

#### Scenario: tokens=0 不阻塞 ready，index-exports 只读输出 latest_* 且不改写历史 manifest

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-readiness --scenario acc-ability-training-readiness-2`
- **THEN** 退出 0 并输出 `pass us-ability-training-readiness.acc-ability-training-readiness-2`：v24 sft-ready 的 `optional_signals_observation` 检查 severity=informational、passed=true、detail 为 rows_with_tokens=0/rows_with_cost=1/rows_with_latency_ms=9，ready=true 且 failed_blockers=[]；9 行 training_rows 的 `signals.tokens` 全 null、无 credit/token_estimat/points 字段；`index-exports --root <obs-training-exports> --out <临时>` 退出 0，summary.export_count=24 与 exports 列表一致、package_count=4 与 packages 列表一致，latest_export/latest_ready_export dataset_id=`obs-train-e2b7a74f7a2c24f2`，latest_ready_package package_id=`obs-pkg-2da2df50bb509089`，orphan_packages=[]；扫描前后导出根目录条目与所有 manifest mtime 完全一致

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/ability-training-readiness-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明两条场景；`product-blueprints/ability-training.yaml` 的 `us-ability-training-readiness` MUST 在 `links.changes` 登记本 change 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-training-readiness-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 前者输出 `ability-training-readiness-evidence: 2 scenario declaration(s) valid`（exit 0），后者 strict 通过且故事 `status` 仍为 `draft`