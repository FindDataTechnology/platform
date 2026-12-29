# Tasks

## 1. 场景证据与声明（paas-tide）

- [x] 1.1 `scripts/test-ability-training-stories.mjs` 头部注释与 node:fs import 增补（`mkdirSync`），新增 `writeProvenanceTrainer` / `expectRunRejected` helper
- [x] 1.2 新增 `us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-1` 只读探针：8 类非法 config → `CONFIG_INVALID` 且不产 job 目录；合规 config 保留 provenance 且改 revision 改变 config_hash/job_id；合规 manifest → run 的 `adapter_manifest_digest`/六键 `adapter_provenance`/`adapter.files` 含 manifest 并复算 `adapter_digest`/`adapter_id`/`run_id`；重跑复现与仅改 `peft_config` 改变摘要；17 例（15 类）manifest 反例 → `ADAPTER_MANIFEST_INVALID` 且不写 `training_run.json`；prebuilt 正反例与 `ADAPTER_MISSING`
- [x] 1.3 新增 `us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-2`：registry 5 条审计与 provenance 暴露（record/active/preserved_active/rollback_basis/status）；`validate-adapter-registry` 有效 registry 与 11 类篡改具名 failed_check（`adapter-status` 同失败集）；4 类 run provenance 破坏被 `apply-eval-gate` 拒绝且 registry 无变化
- [x] 1.4 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明
- [x] 1.5 新增 `specs/ability-training-adapter-provenance-evidence/spec.md` 与本 `tasks.md`

## 2. 蓝图双侧登记

- [x] 2.1 `product-blueprints/ability-training.yaml`：`us-ability-training-adapter-provenance` 登记 `links.repos: [zhiyantai-internal]` 与 `links.changes: [ability-training-adapter-provenance-evidence]`；version 7→8 并补 history v8；`status` 保持 `draft`，验收场景文案不变

## 3. 验证（2026-12-30 实测）

- [x] 3.1 `node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-provenance --scenario acc-ability-training-adapter-provenance-1` → pass（exit 0）
- [x] 3.2 `node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-provenance --scenario acc-ability-training-adapter-provenance-2` → pass（exit 0）
- [x] 3.3 既有 `us-ability-training-loop` acc-1/2/3 与 `us-ability-training-heldout-eval` acc-1/2 复跑 → pass（exit 0）
- [x] 3.4 `node scripts/check-story-acceptance-decl.mjs ability-training-adapter-provenance-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 3.5 `openspec validate ability-training-adapter-provenance-evidence --strict` → valid（exit 0）
- [x] 3.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → strict 通过（version 8，故事 status=draft）
- [x] 3.7 上游 `pytest -q tests/test_bench_obs_runtime.py -k "training_rows_split_dedupe_comparability_and_validation or adapter_consumption or heldout_eval"` → 6 passed, 26 deselected
- [x] 3.8 `git diff --check` → exit 0，无空白错误

## Workflow follow-up

- 归档时把 `specs/ability-training-adapter-provenance-evidence/spec.md` 合并进 `openspec/specs/ability-training-adapter-provenance-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 上游 provenance 实现在 `zhiyantai-internal` 只读基线 `93d3eb3`（origin/main）；场景证据使用确定性 fixture trainer 验证契约，真实 GPU QLoRA/SFT 训练、真实 PEFT 权重解析与模型加载不在本 change 证据范围。
- `us-ability-training-adapter-provenance` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。