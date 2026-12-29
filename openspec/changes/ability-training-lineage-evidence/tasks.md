# Tasks

## 1. 场景证据与声明

- [x] 1.1 新增 `scripts/test-ability-training-stories.mjs` 的 `us-ability-training-lineage.acc-ability-training-lineage-1` 只读探针：v24 4 条谱系边（3 split + 1 deprecate）relation_id 唯一；pilot@0.1.0 快照 deprecated=true 且 digest 与谱系边一致；9 条 training_rows 匹配不可变快照 digest、无 pilot 伪造行；`lib/ability-store.test.js` append-only 谱系幂等单测 pass 1
- [x] 1.2 新增 `us-ability-training-lineage.acc-ability-training-lineage-2` 只读探针：scope_counts 25/1；多能力 spawn company+research 标 `multi_ability_unattributed`/`attributable=false`/`primary_ability=null` 且不进 training_rows；family commercial 去重 21 < 逐版本合计 22，members=4/roots=pilot@0.1.0；single_ability 细分 25 / 总 26
- [x] 1.3 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖故事全部 2 条 Given/When/Then 场景
- [x] 1.4 新增 `specs/ability-training-lineage-evidence/spec.md` 规格增量与本 `tasks.md`

## 2. 蓝图双侧登记与文案校准

- [x] 2.1 `product-blueprints/ability-training.yaml`：校准 `acc-ability-training-lineage-1` 为「pilot@0.1.0 不可变快照保留 deprecated=true、无历史样本时不伪造训练行」；`us-ability-training-lineage.links.changes` 追加 `ability-training-lineage-evidence`；version 1→2、updated 2026-12-29、追加 history v2；`status` 保持 `draft`

## 3. 验证（2026-12-29 实测）

- [x] 3.1 `node scripts/test-ability-training-stories.mjs --story us-ability-training-lineage --scenario acc-ability-training-lineage-1` → pass（exit 0）：4 条谱系边 relation_id 唯一；pilot@0.1.0 快照 digest=e962df91e5f3… deprecated=true；9 行匹配不可变快照 digest、无伪造 pilot 行；ability-store 幂等单测通过
- [x] 3.2 `node scripts/test-ability-training-stories.mjs --story us-ability-training-lineage --scenario acc-ability-training-lineage-2` → pass（exit 0）：多能力 spawn=83cf66b4… scope=multi_ability_unattributed/attributable=false，未进 training_rows；family commercial 21 < 版本合计 22；single_ability 25 / 总 26
- [x] 3.3 `node scripts/check-story-acceptance-decl.mjs ability-training-lineage-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 3.4 `openspec validate ability-training-lineage-evidence --strict` → valid（exit 0）
- [x] 3.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → `OK — 5 story(ies), version 2`（exit 0）
- [x] 3.6 `git diff --check` → exit 0，无空白错误

## Workflow follow-up

- 归档时把 `specs/ability-training-lineage-evidence/spec.md` 合并进 `openspec/specs/ability-training-lineage-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-ability-training-lineage` 的 `status` 保持 `draft`，本 change 不手改蓝图状态；`lib/ability-store.test.js` 需要 paas-tide `node_modules`（探针在依赖缺失时按 exit 2 fail-closed）。