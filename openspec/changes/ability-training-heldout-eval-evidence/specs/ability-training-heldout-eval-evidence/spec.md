# ability-training-heldout-eval-evidence Specification

## Purpose

锁定 `ability-training` 蓝图 `us-ability-training-heldout-eval` 两条验收场景的证据口径：从 ready 训练包 test split 确定性导出冻结评估集与 manifest；拒绝 train/validation 泄漏、未知样本与摘要篡改；报告绑定 eval_set manifest digest 且保持旧裸 JSONL 用法兼容。证据以基于 v24 真实 ready 包、在临时目录运行上游 CLI 的只读可复跑探针为准。

## ADDED Requirements

### Requirement: acc-ability-training-heldout-eval-1 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-heldout-eval --scenario acc-ability-training-heldout-eval-1` SHALL 核验冻结评估集导出的确定性、manifest 绑定与 `validate-eval-set` 校验通过，以及 blocked 包拒绝导出。

#### Scenario: 两次导出字节一致且 validate-eval-set 通过

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-heldout-eval --scenario acc-ability-training-heldout-eval-1`
- **THEN** 退出 0 并输出 `pass us-ability-training-heldout-eval.acc-ability-training-heldout-eval-1`：v24 ready 包两次 `export-eval-set` 的 `eval_set.jsonl`（3 行、按 sample_key 升序）与 `eval_set_manifest.json` 字节与 sha256 完全一致；manifest 绑定 package_id=`obs-pkg-2da2df50bb509089`、dataset_id=`obs-train-e2b7a74f7a2c24f2`、package_manifest_sha256、split=test、row_count=3、ability_keys 3 项及 eval_set 块 sha256/digest；`validate-eval-set` exit 0、valid=true、failed_checks=[]；v19 legacy/blocked 包导出以 `PACKAGE_NOT_READY` 拒绝且不产产物

### Requirement: acc-ability-training-heldout-eval-2 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-heldout-eval --scenario acc-ability-training-heldout-eval-2` SHALL 核验报告绑定冻结评估集 manifest digest，以及泄漏/未知样本/篡改目录的具名拒绝与旧 JSONL 兼容。

#### Scenario: 合法目录生成绑定报告，泄漏与篡改被具名拒绝

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-heldout-eval --scenario acc-ability-training-heldout-eval-2`
- **THEN** 退出 0 并输出 `pass us-ability-training-heldout-eval.acc-ability-training-heldout-eval-2`：合法冻结目录生成报告并绑定 `eval_set_manifest_sha256` 与 `eval_set_digest`，`eval_set` 块含 manifest_sha256/package_id/dataset_id/package_manifest_sha256/split=test，metrics/by_ability 与裸 JSONL 文件模式一致且重跑同一 report_id；混入 train/validation sample_key 报 `EVAL_SET_LEAKAGE`；未知 sample_key 与 manifest/文件摘要篡改反例报 `EVAL_SET_INVALID`；`build-eval-report` 对 invalid 目录非零退出且不产报告；旧裸 JSONL 9 行报告仍成功且 report_id 与旧实现一致

### Requirement: 声明与蓝图双侧登记

`openspec/changes/ability-training-heldout-eval-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明两条场景；`product-blueprints/ability-training.yaml` 的 `us-ability-training-heldout-eval` MUST 在 `links.changes` 登记本 change、`links.repos` 含 `zhiyantai-internal` 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-training-heldout-eval-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 前者输出 `2 scenario declaration(s) valid`（exit 0），后者 strict 通过且故事 `status` 仍为 `draft`