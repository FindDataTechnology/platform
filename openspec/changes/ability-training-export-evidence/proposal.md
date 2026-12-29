---
lane: fix
stories:
  - us-ability-training-export
---

# Change: ability-training-export-evidence

## Why

`product-blueprints/ability-training.yaml` 的 `us-ability-training-export` 已由上游 `zhiyantai-internal` v18–v24 的训练导出层实现：确定性 `export-training`（稳定 dataset_id/training_rows digest、split-safe task group、可选观测保持 null）、`validate-export` 复算校验、`merge-export` 重算聚合块、`diff-export` 内容级差异与 regression 规则。但蓝图 v1 没有活跃 change、`acceptance.yaml` 与可复跑探针，故事无法从 `draft` 进入证据核验。

## Stories

- `us-ability-training-export` — 作为 r-training-engineer，希望从 bench_obs 导出 training_rows.jsonl 与 manifest，带稳定 dataset_id、split-safe 任务分组、截断保全、增量合并、validate-export 与 diff-export，以便训练数据集版本可复现、可审计、可比较回归。

## What Changes

1. 新增只读探针 `scripts/test-ability-training-stories.mjs` 的 export 两个场景（仅在临时目录写入，不修改 `obs-training-exports` 既有文件）：
   - `acc-ability-training-export-1`：用与 v24 相同的固定参数（2026-12-21..29、group `prompt`/seed `ability-v23-2`、generated_at 固定）连续两次重导，断言两次与既有 v24 的 dataset_id、training_rows digest 完全一致；校验所有 group 只落单一 split；校验 9 行 signals.tokens 全为 null（不估算/不把积分换 token）、cost 观测 1 行、latency 观测 9 行与 length_profile 一致；反证篡改 training_rows 与 manifest counts 分别被 validate-export 报 `digest:training_rows_jsonl` / `count:training_rows`。
   - `acc-ability-training-export-2`：以落盘 v19 为 base、现场导出增量 delta（group_key/bench-obs-default-v1、parent=v19）并 `merge-export --on-conflict delta`，校验 merged 通过 validate-export 且 counts/ability 矩阵/去重/泄漏/split 覆盖/lineage/length 块重算结构完整；diff v18→v19 给出 eligible +2 与 added 2、regressions=[]；v19→v19-prompt 给出 split_changed=1 与 prompt 泄漏 1→0；反向 diff v19→v18 以 exit 3 标 `eligible_rows_decreased`；合成回归 fixture 同时触发 eligible/leakage/normalized/new_empty_splits/right_invalid 回归。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明；新增 `specs/ability-training-export-evidence/spec.md` 与 `tasks.md`。
3. `product-blueprints/ability-training.yaml`：`us-ability-training-export.links.changes` 追加本 change；version 2（与 lineage evidence 同批）、updated 2026-12-29、追加 history v2；故事 `status` 保持 `draft`。

## 判据口径（2026-12-29 实测）

- `acc-ability-training-export-1` → pass（exit 0）：两次重导 dataset_id=`obs-train-e2b7a74f7a2c24f2`、training_rows digest=`6160ff300b66…` 与 v24 一致；9 个 group 全部单 split、0 跨 split；signals tokens 9/9 null、cost 1 行、latency 9 行；篡改行 → invalid `digest:training_rows_jsonl`；篡改计数 → invalid `count:training_rows`。
- `acc-ability-training-export-2` → pass（exit 0）：v19 + 增量 delta（2026-12-29T05:45:00Z 起）merge exit 0 且 validate-export valid，merged=9 行/eligible=9，counts/ability/dedupe/leakage/split_coverage/lineage/length 结构完整；diff v18→v19 eligible +2、training_rows added 2、regressions=[]；v19→v19-prompt split_changed=1、prompt 泄漏 1→0；反向 diff v19→v18 exit 3 标 `eligible_rows_decreased: 9 -> 7`；合成回归 fixture exit 非零且同时列出 eligible_rows_decreased、leakage_cross_split_increased:prompt、normalized_leakage_cross_split_increased:prompt、new_empty_splits: validation、right_export_invalid。
- 说明：merge 证据使用现场增量 delta 与 `--on-conflict delta`（v19 为旧 group_key 配置，同一 spawn 在 base 与 delta 重算时 training_split 可能不同，冲突由 delta 显式覆盖后重算并通过 validate-export）；不写导出根目录。

## Non-goals

- 不改 `zhiyantai-internal` 导出实现、不改既有 `obs-training-exports` 落盘产物；不写库（export-training 仅从源库读取事实）。
- 不估算 token/cost/latency、不把积分换算为 token；不自动修复泄漏或重切 split。
- 不把故事 `status` 手改为 `verified`；verified 由 Tide gate/verdict 依据场景证据判定。

## Impact

- 脚本：`scripts/test-ability-training-stories.mjs`（新增 export 探针）。
- 文档/规格：`openspec/changes/ability-training-export-evidence/*`、`product-blueprints/ability-training.yaml`（links + version + history）。