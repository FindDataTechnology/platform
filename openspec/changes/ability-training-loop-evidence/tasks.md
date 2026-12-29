# Tasks

## 1. 场景证据与声明

- [x] 1.1 新增 `scripts/test-ability-training-stories.mjs` 的 `us-ability-training-loop.acc-ability-training-loop-1` 只读探针：prepare 字节一致与 job_id/evidence；fixture trainer 两次 run 复现 run_id/adapter_digest/文件摘要；seed43 差异；run evidence 绑定 package_id/dataset_id/input_files_sha256/config_hash/seed；blocked/invalid 拒绝且不产 job；admission 后 manifest 变更拒绝运行
- [x] 1.2 新增 `us-ability-training-loop.acc-ability-training-loop-2`：9 行/5 ability eval set；report 复算；overall accuracy/faithfulness 的 value/n/null/absent；逐 ability 样本量与 null 指标；gate below_min / ability_metric_missing / pass 三路
- [x] 1.3 新增 `us-ability-training-loop.acc-ability-training-loop-3`：fresh 拒绝不设 active；A 登记与 record 绑定；B 低分 max_drop 阻止且 active 保留 A/rollback_basis=A；B 高分晋升 previous=A；rollback 回 A；adapter-status valid + 2 adapters + 5 条审计顺序
- [x] 1.4 新增 `acceptance.yaml`：3 条 `command-succeeds` 场景声明
- [x] 1.5 新增 `specs/ability-training-loop-evidence/spec.md` 与本 `tasks.md`

## 2. 蓝图双侧登记

- [x] 2.1 `product-blueprints/ability-training.yaml`：`us-ability-training-loop` 去规划中并登记 `links.repos/links.changes`；O5 去规划中；version 3、updated 2026-12-29、追加 history v3；`status` 保持 `draft`

## 3. 验证（2026-12-29 实测）

- [x] 3.1 `node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-1` → pass（exit 0）
- [x] 3.2 `node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-2` → pass（exit 0）
- [x] 3.3 `node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-3` → pass（exit 0）
- [x] 3.4 `node scripts/check-story-acceptance-decl.mjs ability-training-loop-evidence` → `3 scenario declaration(s) valid`（exit 0）
- [x] 3.5 `openspec validate ability-training-loop-evidence --strict` → valid（exit 0）
- [x] 3.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → strict 通过（version 3）
- [x] 3.7 `git diff --check` → exit 0，无空白错误

## Workflow follow-up

- 归档时把 `specs/ability-training-loop-evidence/spec.md` 合并进 `openspec/specs/ability-training-loop-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 场景证据使用确定性 fixture trainer 验证训练/评估/注册闭环契约；真实 GPU QLoRA/SFT 训练与真实模型权重不在本 change 证据范围。
- `us-ability-training-loop` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。