# Tasks

## 1. 场景证据与声明

- [x] 1.1 复用 `scripts/test-ability-training-stories.mjs` 的 `us-ability-training-heldout-eval.acc-ability-training-heldout-eval-1` 只读探针：冻结导出字节一致、manifest 绑定、validate-eval-set 通过、blocked 包拒绝导出
- [x] 1.2 复用 `us-ability-training-heldout-eval.acc-ability-training-heldout-eval-2`：合法目录报告绑定、泄漏 `EVAL_SET_LEAKAGE`、未知/篡改 `EVAL_SET_INVALID`、invalid 目录不产报告、旧 JSONL 兼容
- [x] 1.3 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明
- [x] 1.4 新增 `specs/ability-training-heldout-eval-evidence/spec.md` 与本 `tasks.md`

## 2. 蓝图载体登记

- [x] 2.1 `product-blueprints/ability-training.yaml`：`us-ability-training-heldout-eval` 登记 `links.repos: [zhiyantai-internal]` 与 `links.changes: [ability-training-heldout-eval-evidence]`；`status` 保持 `draft`

## 3. 验证（2026-12-30 实测）

- [x] 3.1 `node scripts/test-ability-training-stories.mjs --story us-ability-training-heldout-eval --scenario acc-ability-training-heldout-eval-1` → pass（exit 0）
- [x] 3.2 `node scripts/test-ability-training-stories.mjs --story us-ability-training-heldout-eval --scenario acc-ability-training-heldout-eval-2` → pass（exit 0）
- [x] 3.3 `node scripts/check-story-acceptance-decl.mjs ability-training-heldout-eval-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 3.4 `openspec validate ability-training-heldout-eval-evidence --strict` → valid（exit 0）
- [x] 3.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → strict 通过（version 6）
- [x] 3.6 `git diff --check` → exit 0

## Workflow follow-up

- 归档时把 `specs/ability-training-heldout-eval-evidence/spec.md` 合并进 `openspec/specs/ability-training-heldout-eval-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 上游实现位于 `zhiyantai-internal` commit `93d3eb3`（`export-eval-set` / `validate-eval-set` / `build-eval-report --eval-set DIR`）；真实 GPU 训练/推理仍不在本 change 范围。
- `us-ability-training-heldout-eval` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。