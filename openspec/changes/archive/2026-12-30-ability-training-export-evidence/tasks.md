# Tasks

## 1. 场景证据与声明

- [x] 1.1 新增 `scripts/test-ability-training-stories.mjs` 的 `us-ability-training-export.acc-ability-training-export-1` 只读探针：固定参数两次重导复现 v24 的 dataset_id 与 training_rows digest；9 个 group 单 split；tokens 9/9 null、cost 1 / latency 9 与 length_profile 一致；篡改行 → invalid `digest:training_rows_jsonl`、篡改计数 → invalid `count:training_rows`
- [x] 1.2 新增 `us-ability-training-export.acc-ability-training-export-2` 只读探针：v19 base + 现场 delta → merge（`--on-conflict delta`）valid 且 8 个重算块结构完整；diff v18→v19 eligible +2/added 2；v19→v19-prompt split_changed=1 与 prompt 泄漏 1→0；反向 diff exit 3 标 eligible_rows_decreased；合成回归 fixture 触发 eligible/leakage/normalized/new_empty_splits/right_invalid
- [x] 1.3 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖故事全部 2 条 Given/When/Then 场景
- [x] 1.4 新增 `specs/ability-training-export-evidence/spec.md` 规格增量与本 `tasks.md`

## 2. 蓝图双侧登记

- [x] 2.1 `product-blueprints/ability-training.yaml`：`us-ability-training-export.links.changes` 追加 `ability-training-export-evidence`；version 2、updated 2026-12-29、追加 history v2；`status` 保持 `draft`

## 3. 验证（2026-12-29 实测）

- [x] 3.1 `node scripts/test-ability-training-stories.mjs --story us-ability-training-export --scenario acc-ability-training-export-1` → pass（exit 0）：dataset_id=obs-train-e2b7a74f7a2c24f2、training_rows digest=6160ff300b66… 与 v24 一致；9 group 单 split；tokens 全 null，cost 1 / latency 9；篡改反证通过
- [x] 3.2 `node scripts/test-ability-training-stories.mjs --story us-ability-training-export --scenario acc-ability-training-export-2` → pass（exit 0）：merge valid（counts=9/eligible=9、块结构完整）；diff v18→v19 eligible +2；v19→v19-prompt split_changed=1、泄漏 1→0；反向 diff exit 3；合成回归 fixture 五类回归齐全
- [x] 3.3 `node scripts/check-story-acceptance-decl.mjs ability-training-export-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 3.4 `openspec validate ability-training-export-evidence --strict` → valid（exit 0）
- [x] 3.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → strict 通过（version 2）
- [x] 3.6 `git diff --check` → exit 0，无空白错误

## Workflow follow-up

- 归档时把 `specs/ability-training-export-evidence/spec.md` 合并进 `openspec/specs/ability-training-export-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 探针每次按现场数据库导出增量 delta（2026-12-29T05:45:00Z 起），若当日后续新增数据导致 merge 校验失败，需要刷新固定证据产物或使用冻结 delta；当前实测 2026-12-29 为 pass。
- `us-ability-training-export` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。