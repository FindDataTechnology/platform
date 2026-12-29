# ability-training-loop-evidence Specification

## Purpose

锁定 `ability-training` 蓝图 `us-ability-training-loop` 三条验收场景的证据口径：训练作业准入与确定性 job/run/adapter 证据链；绑定固定评估集的 value/n/null/absent 评估报告与具名门禁；adapter registry 的阻止/晋升/回滚与状态审计。证据以基于 v24 真实 ready 包、在临时目录运行上游 CLI 与确定性 fixture trainer 的只读可复跑探针为准；不运行真实 GPU 训练，fixture adapter 不作为可用模型权重。

## ADDED Requirements

### Requirement: acc-ability-training-loop-1 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-1` SHALL 核验 job 准入与确定性、run/adapter 可复现、seed 隔离、blocked/invalid 拒绝及 admission 后 package 变化拒绝。

#### Scenario: 同输入复现 job/run/adapter，blocked/invalid/变更包在启动前被拒

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-1`
- **THEN** 退出 0 并输出 `pass us-ability-training-loop.acc-ability-training-loop-1`：同 v24 包+config seed42 两次 `prepare-training-job` 得同一 job_id=`obs-job-5475bcfe1150d802` 且 training_job.json 字节一致、evidence 深层相等；同 job 两次 `run-training-job`（临时确定性 fixture trainer）复现同一 run_id=`obs-run-d28403c043621c8a`、adapter_id=`obs-adapter-3b41892fa4d5d70a`、adapter_digest 与 adapter 文件 sha256；run evidence 含 package_id=`obs-pkg-2da2df50bb509089`、dataset_id=`obs-train-e2b7a74f7a2c24f2`、input_files_sha256、config_hash、seed；seed43 得到不同 job_id/run_id/adapter_digest；v19 blocked 包 `prepare-training-job` exit 1 报 `PACKAGE_NOT_READY` 且不产 job 目录；v24 删 normalized_leakage 的 invalid 包 exit 1 报 `PACKAGE_INVALID` 且不产 job 目录；prepare 后改 package manifest warnings 再 `run-training-job` exit 1 报 `PACKAGE_CHANGED` 或 `PACKAGE_INVALID`

### Requirement: acc-ability-training-loop-2 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-2` SHALL 核验 eval report 的总体/逐 ability 指标、样本量与 null 缺失语义，以及门禁具名失败与通过路径。

#### Scenario: 评估报告保留 null 指标，门禁按阈值与指标缺失具名裁决

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-2`
- **THEN** 退出 0 并输出 `pass us-ability-training-loop.acc-ability-training-loop-2`：9 行 / 5 ability key 评估集生成报告 `report_id` 复算一致、sample_count=9/result_count=9/missing_sample_count=0；overall accuracy `{value:0.833333,n:9,null:0,absent:0}`、faithfulness `{value:0.8,n:8,null:1,absent:0}`；by_ability 恰为 commercial-analysis-company@1.0.0(1)、commercial-analysis-research@1.0.0(5)、commercial-analysis-store@1.0.0(1)、local-ops-smoke@1.0.0(1)、local-ops-smoke@1.0.1(1)，且 `local-ops-smoke@1.0.1.metrics.faithfulness`=`{value:null,n:0,null:1,absent:0}`；gate min accuracy 0.95 exit 1 且 overall `below_min`；gate min faithfulness 0.5 exit 1 且 `ability_metric_missing`（scope=ability:local-ops-smoke@1.0.1、metric=faithfulness）；min accuracy 0.45 + min_samples_per_ability 1 exit 0 且 passed=true/applied=true

### Requirement: acc-ability-training-loop-3 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-3` SHALL 核验 adapter registry 的 fresh 拒绝、首次登记、max_drop 阻止、晋升、回滚与 adapter-status 审计一致性。

#### Scenario: 门禁失败保留旧 adapter 与 rollback_basis，晋升绑定数据版本且可回滚

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-3`
- **THEN** 退出 0 并输出 `pass us-ability-training-loop.acc-ability-training-loop-3`：fresh gate-fail exit 1、applied=false 且 active=null；seed42 gate-pass 首次登记 active=A，`adapters/<A>.json` 绑定 package_id=`obs-pkg-2da2df50bb509089`、dataset_id=`obs-train-e2b7a74f7a2c24f2`、config_hash、seed=42、eval_report_id，并含 package_manifest_sha256 与 input_files_sha256；seed43 低分报告在 max_drop 0.1 下 exit 1、applied=false、gate reasons 含 overall `drop_exceeds`、active.json 仍指向 A、audit `rollback_basis.adapter_id=A`；seed43 高分报告通过晋升为 B 且 previous_adapter_id=A、rollback_basis=A；`rollback-adapter` exit 0 回 A 且审计 `adapter_rolled_back`；`adapter-status` exit 0、valid=true、adapters 共 2 个且 audit 事件序列严格为 promotion_blocked→adapter_registered→promotion_blocked→adapter_promoted→adapter_rolled_back

### Requirement: 声明与蓝图双侧登记

`openspec/changes/ability-training-loop-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明三条场景；`product-blueprints/ability-training.yaml` 的 `us-ability-training-loop` MUST 在 `links.changes` 登记本 change、`links.repos` 含 `zhiyantai-internal` 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-training-loop-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 前者输出 `3 scenario declaration(s) valid`（exit 0），后者 strict 通过且故事 `status` 仍为 `draft`