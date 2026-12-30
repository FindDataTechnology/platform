---
lane: fix
stories:
  - us-ability-training-readiness
---

# Change: ability-training-readiness-evidence

## Why

`product-blueprints/ability-training.yaml` 的 `us-ability-training-readiness` 已由上游 `zhiyantai-internal` v19–v24 实现：`assess-export` 的显式 preset（sft-ready/strict）与具名 blocker、`package-export --require-ready` 门禁、自描述训练包（splits/sft/agentic/dataset_card/package_manifest + length_profile + normalized_leakage + readiness + package_id 复算）与只读 `index-exports` 产物索引。但蓝图 v1 缺少活跃 change、`acceptance.yaml` 与可复跑探针，准入门禁与可选观测策略无法由 Tide 场景证据核验。

## Stories

- `us-ability-training-readiness` — 作为 r-training-engineer，希望用显式 preset 判断导出是否 ready，并可要求 ready 才打包；包内包含 splits、sft、dataset_card 与 package_manifest，支持长度画像、归一化泄漏诊断、包校验与产物索引，以便下游训练只消费通过门禁且自描述的数据包。

## What Changes

1. 新增只读探针 `scripts/test-ability-training-stories.mjs` 的 readiness 两个场景（所有打包/索引输出写临时目录）：
   - `acc-ability-training-readiness-1`：v24 `assess-export --preset sft-ready` exit 0 ready/blockers=[]；`--preset strict` exit 1 blocked 且具名 `eligible_rows_minimum` + `split_minimum_rows`；v19 `sft-ready` exit 1 blocked 且具名 `split_minimum_rows` + `cross_split_leakage` + `cross_split_normalized_leakage`；`package-export --require-ready` 拒绝 v19（exit 2、提示 not training-ready、不产出目录）；接受 v24 且重打包 package_id 与既有包一致 `obs-pkg-2da2df50bb509089`，splits/sft/agentic 行数逐 split 5/1/3，validate-package 复算 package_id、length_profile、normalized_leakage、readiness、counts_by_split 通过；反证篡改 package_id 报 `package_id_recomputes` + `dataset_card_package_id`。
   - `acc-ability-training-readiness-2`：v24 `sft-ready` 中 `optional_signals_observation` 为 severity=informational/passed=true（rows_with_tokens=0、cost=1、latency=9）且不阻塞 ready；9 行 `signals.tokens` 全 null、无积分/估算字段；`index-exports --root <导出根> --out <临时>` 只读扫描 24 exports / 4 packages，输出 latest_export/latest_ready_export=v24、latest_ready_package=`obs-pkg-2da2df50bb509089`、orphan_packages=[]，根目录条目与各 manifest mtime 未变化。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明；新增 `specs/ability-training-readiness-evidence/spec.md` 与 `tasks.md`。
3. `product-blueprints/ability-training.yaml`：`us-ability-training-readiness.links.changes` 追加本 change；version 2、updated 2026-12-29、追加 history v2；故事 `status` 保持 `draft`。

## 判据口径（2026-12-29 实测）

- `acc-ability-training-readiness-1` → pass（exit 0）：v24 sft-ready=ready(failed_blockers=[])，strict=blocked(eligible_rows_minimum,split_minimum_rows)；v19 sft-ready=blocked(split_minimum_rows,cross_split_leakage,cross_split_normalized_leakage)；--require-ready 拒绝 v19 exit 2 且不产包；v24 重打包 package_id=obs-pkg-2da2df50bb509089，splits/sft/agentic 5/1/3，5 项包校验通过；篡改 package_id → invalid package_id_recomputes+dataset_card_package_id。
- `acc-ability-training-readiness-2` → pass（exit 0）：optional_signals_observation informational/passed（tokens=0 cost=1 latency=9），ready=true；9 行 tokens 全 null；index-exports 24 exports/4 packages，latest_ready_export=obs-train-e2b7a74f7a2c24f2、latest_ready_package=obs-pkg-2da2df50bb509089、orphan_packages=0，根目录条目与 manifest mtime 均未变化。

## Non-goals

- 不改 `zhiyantai-internal` 门禁/打包/索引实现，不发布新包到 `obs-training-exports` 根目录、不重写历史 manifest。
- 不估算 token、不把积分换算为 token/成本；缺失观测保持 null 且可选观测仅 informational。
- 不自动重切 split、清洗泄漏或增补样本。
- 不把故事 `status` 手改为 `verified`；verified 由 Tide gate/verdict 依据场景证据判定。

## Impact

- 脚本：`scripts/test-ability-training-stories.mjs`（新增 readiness 探针）。
- 文档/规格：`openspec/changes/ability-training-readiness-evidence/*`、`product-blueprints/ability-training.yaml`（links + version + history）。