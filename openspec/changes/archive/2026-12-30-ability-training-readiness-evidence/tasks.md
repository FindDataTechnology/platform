# Tasks

## 1. 场景证据与声明

- [x] 1.1 新增 `scripts/test-ability-training-stories.mjs` 的 `us-ability-training-readiness.acc-ability-training-readiness-1` 只读探针：v24 sft-ready=ready/无 blocker、strict=blocked（eligible_rows_minimum+split_minimum_rows）；v19 sft-ready=blocked（3 个具名 blocker）；--require-ready 拒绝 v19 exit 2 且不产包、接受 v24 重打包 package_id=obs-pkg-2da2df50bb509089；splits/sft/agentic 5/1/3 与 5 项复算校验通过；篡改 package_id → invalid package_id_recomputes+dataset_card_package_id
- [x] 1.2 新增 `us-ability-training-readiness.acc-ability-training-readiness-2` 只读探针：optional_signals_observation severity=informational/passed=true（tokens=0 cost=1 latency=9）不阻塞 ready；9 行 tokens 全 null 且无积分/估算字段；index-exports 只读输出 24 exports/4 packages、latest_ready_export=v24、latest_ready_package=obs-pkg-2da2df50bb509089、orphan_packages=[]，根目录条目与 manifest mtime 不变
- [x] 1.3 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖故事全部 2 条 Given/When/Then 场景
- [x] 1.4 新增 `specs/ability-training-readiness-evidence/spec.md` 规格增量与本 `tasks.md`

## 2. 蓝图双侧登记

- [x] 2.1 `product-blueprints/ability-training.yaml`：`us-ability-training-readiness.links.changes` 追加 `ability-training-readiness-evidence`；version 2、updated 2026-12-29、追加 history v2；`status` 保持 `draft`

## 3. 验证（2026-12-29 实测）

- [x] 3.1 `node scripts/test-ability-training-stories.mjs --story us-ability-training-readiness --scenario acc-ability-training-readiness-1` → pass（exit 0）：v24 ready / strict blocked；v19 blocked；--require-ready 拒绝 v19 exit 2 且不产包；v24 重打包 package_id 一致、5/1/3 对齐、5 项复算通过；篡改 package_id 被检出
- [x] 3.2 `node scripts/test-ability-training-stories.mjs --story us-ability-training-readiness --scenario acc-ability-training-readiness-2` → pass（exit 0）：optional_signals_observation informational/passed（tokens=0 cost=1 latency=9）；9 行 tokens 全 null；index-exports 24/4，latest 均指向 v24、orphan=0、根目录与 manifest mtime 未变
- [x] 3.3 `node scripts/check-story-acceptance-decl.mjs ability-training-readiness-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 3.4 `openspec validate ability-training-readiness-evidence --strict` → valid（exit 0）
- [x] 3.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → strict 通过（version 2）
- [x] 3.6 `git diff --check` → exit 0，无空白错误

## Workflow follow-up

- 归档时把 `specs/ability-training-readiness-evidence/spec.md` 合并进 `openspec/specs/ability-training-readiness-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `index-exports` 证据依赖 `obs-training-exports` 根目录当前历史产物数量（24 exports/4 packages）；后续新增落盘产物时 export_count/package_count 下限仍成立，但 latest_ready_* 需由实际最新 ready 产物承接。
- `us-ability-training-readiness` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。