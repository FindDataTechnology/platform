# Tasks

## 1. 场景证据与声明

- [x] 1.1 新增 `scripts/test-ability-training-stories.mjs` 的 `us-ability-training-package-integrity.acc-ability-training-package-integrity-1` 只读探针：v24 valid/0 warning；v19 legacy valid + 4 类 legacy warning + package_id 复算；临时反例包分别删 normalized_leakage/length_profile/readiness → invalid 且 failed_checks 命中对应 `*_present`、不退回 legacy warning
- [x] 1.2 收紧 `us-ability-training-agentic-projection.acc-ability-training-agentic-2`：新包缺 normalized_leakage 报 invalid normalized_leakage_present，移除缺块放行的旧文案
- [x] 1.3 新增 `acceptance.yaml`：1 条 `command-succeeds` 场景声明
- [x] 1.4 新增 `specs/ability-training-v25-package-integrity-evidence/spec.md` 与本 `tasks.md`

## 2. 蓝图双侧登记

- [x] 2.1 `product-blueprints/ability-training.yaml`：新增 `us-ability-training-package-integrity`（draft）并登记 `links.changes`；`us-ability-training-agentic-projection` 验收移除旧缺口；version 3、updated 2026-12-29、追加 history v3

## 3. 验证（2026-12-29 实测）

- [x] 3.1 `node scripts/test-ability-training-stories.mjs --story us-ability-training-package-integrity --scenario acc-ability-training-package-integrity-1` → pass（exit 0）
- [x] 3.2 `node scripts/test-ability-training-stories.mjs --story us-ability-training-agentic-projection --scenario acc-ability-training-agentic-2` → pass（exit 0）
- [x] 3.3 `node scripts/check-story-acceptance-decl.mjs ability-training-v25-package-integrity-evidence` → `1 scenario declaration(s) valid`（exit 0）
- [x] 3.4 `openspec validate ability-training-v25-package-integrity-evidence --strict` → valid（exit 0）
- [x] 3.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → strict 通过（version 3）
- [x] 3.6 `git diff --check` → exit 0，无空白错误

## Workflow follow-up

- 归档时把 `specs/ability-training-v25-package-integrity-evidence/spec.md` 合并进 `openspec/specs/ability-training-v25-package-integrity-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-ability-training-package-integrity` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。