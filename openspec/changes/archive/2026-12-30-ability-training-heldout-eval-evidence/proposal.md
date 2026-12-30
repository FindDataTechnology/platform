---
lane: fix
stories:
  - us-ability-training-heldout-eval
---

# Change: ability-training-heldout-eval-evidence

## Why

蓝图 `us-ability-training-heldout-eval` 的冻结评估集导出与泄漏校验已由上游 `zhiyantai-internal` v29（commit `93d3eb3`）实现：`export-eval-set`、`validate-eval-set` 与 `build-eval-report --eval-set DIR` 已接入 `scripts/bench_obs.py` 与 `src/bench/obs/training_loop.py`，并在 `tests/test_bench_obs_runtime.py` 覆盖。此前 Tide Sprint 的 pkt-003 已把只读场景探针落到 `scripts/test-ability-training-stories.mjs`，但缺少与本故事绑定的活跃 evidence change 与蓝图 `links.changes`，导致故事在扫描中仍是无载体缺口。本 change 登记可复跑场景证据并补齐蓝图载体链接。

## Stories

- `us-ability-training-heldout-eval` — 作为 r-training-engineer，希望从已验证 ready 训练包的 test split 导出冻结评估集与 manifest，绑定 package_id/dataset_id/package digest、逐 ability 覆盖与确定性 eval-set digest，并拒绝混入 train/validation 或未知样本的评估集，以便评估不再使用手工拼装或泄漏样本。

## What Changes

1. 复用 `scripts/test-ability-training-stories.mjs` 已有的 `us-ability-training-heldout-eval` 两条只读探针（输出仅写临时目录，基于 v24 真实 ready 包 `obs-pkg-2da2df50bb509089` / dataset `obs-train-e2b7a74f7a2c24f2`）：
   - `acc-ability-training-heldout-eval-1`：两次 `export-eval-set` 的 `eval_set.jsonl` 与 `eval_set_manifest.json` 字节一致；manifest 绑定 package/dataset/package_manifest_sha256/split=test/row_count/ability_keys；`validate-eval-set` exit 0 且 `failed_checks=[]`；v19 blocked 包以 `PACKAGE_NOT_READY` 拒绝导出。
   - `acc-ability-training-heldout-eval-2`：合法冻结目录生成绑定 `eval_set_manifest_sha256` 与 `eval_set_digest` 的报告；train/validation 泄漏键报 `EVAL_SET_LEAKAGE`；未知 sample_key 与 manifest/文件摘要篡改报 `EVAL_SET_INVALID`；`build-eval-report` 对 invalid 目录非零退出且不产报告；旧裸 JSONL 用法保持兼容。
2. 新增 `acceptance.yaml`（2 条 `command-succeeds`）、`specs/ability-training-heldout-eval-evidence/spec.md` 与 `tasks.md`。
3. `product-blueprints/ability-training.yaml`：`us-ability-training-heldout-eval` 补 `links.repos: [zhiyantai-internal]` 与 `links.changes: [ability-training-heldout-eval-evidence]`；故事 `status` 保持 `draft`，`verified` 由 Tide gate/verdict 判定。

## 判据口径（2026-12-30 实测）

- `acc-ability-training-heldout-eval-1` → pass（exit 0）：导出字节一致；`validate-eval-set` valid=true、failed_checks=[]；v19 blocked 包被 `PACKAGE_NOT_READY` 拒绝。
- `acc-ability-training-heldout-eval-2` → pass（exit 0）：合法目录报告绑定 manifest digest；泄漏 → `EVAL_SET_LEAKAGE`，未知键/篡改 → `EVAL_SET_INVALID`，invalid 目录不产报告；旧裸 JSONL 报告 report_id 与旧实现一致。

## Non-goals

- 不新增上游实现；不改写历史导出/训练包；不运行真实 GPU 训练或真实推理评估。
- 不把故事 `status` 手改为 `verified`；不自动归档本 change。

## Impact

- 脚本：`scripts/test-ability-training-stories.mjs`（复用 pkt-003 已落地的 held-out eval 探针，无新增上游改动）。
- 文档/规格：`openspec/changes/ability-training-heldout-eval-evidence/*`、`product-blueprints/ability-training.yaml`。