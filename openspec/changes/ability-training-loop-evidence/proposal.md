---
lane: fix
stories:
  - us-ability-training-loop
---

# Change: ability-training-loop-evidence

## Why

蓝图 v2 的 `us-ability-training-loop` 仍是规划项，缺少训练/评估/adapter 注册闭环的活跃 change 与可复跑场景证据。上游 `zhiyantai-internal` v26–v28 已实现确定性训练作业、外部 trainer 契约、可比较评估报告与具名门禁/adapter registry（`src/bench/obs/training_loop.py` + `bench_obs.py` 六个子命令）：admission 绑定 package 证据、job/run 可复现、eval report 保留 value/n/null/absent、门禁失败保留旧 adapter 并记 rollback_basis、通过才登记不可变 adapter record 并支持回滚与状态审计。本次将该大版本登记为 Tide change，并用确定性 fixture trainer 的场景证据核验闭环契约（真实 GPU QLoRA/SFT 未运行，fixture adapter 仅用于验证契约，不是可用模型权重）。

## Stories

- `us-ability-training-loop` — 作为 r-model-reviewer，希望训练作业只消费已验证且 ready 的 package，记录 package_id/dataset_id/文件 digest、配置 hash 与随机种子，产出确定性 job/run/adapter 证据链、可比评估报告与具名门禁裁决，门禁失败时保留旧 adapter 并记录回滚依据，以便从训练数据到模型产物的每一步可追溯，失败切换不污染当前版本。

## What Changes

1. 扩展 `scripts/test-ability-training-stories.mjs` 新增 `us-ability-training-loop` 三个只读探针（全部输出写临时目录，基于 v24 真实 ready 包 `obs-pkg-2da2df50bb509089` / dataset `obs-train-e2b7a74f7a2c24f2`）：
   - `acc-ability-training-loop-1`：同 package+config 两次 `prepare-training-job` 产出同一 job_id=`obs-job-5475bcfe1150d802` 且 training_job.json 字节一致；同 job 两次 `run-training-job`（确定性 fixture trainer）复现 run_id=`obs-run-d28403c043621c8a` / adapter=`obs-adapter-3b41892fa4d5d70a` / adapter_digest / adapter 文件 sha256；seed 43 产生不同 job/run/adapter；run evidence 绑定 package_id/dataset_id/input_files_sha256/config_hash/seed；v19 blocked 包报 `PACKAGE_NOT_READY` 且不产 job；v24 删 normalized_leakage 的 invalid 包报 `PACKAGE_INVALID` 且不产 job；admission 后改 package manifest 在运行前被拒（PACKAGE_CHANGED/PACKAGE_INVALID）。
   - `acc-ability-training-loop-2`：9 行 / 5 ability key 的固定评估集；`build-eval-report` 报告 overall accuracy `{0.833333,n:9,null:0,absent:0}`、faithfulness `{0.8,n:8,null:1,absent:0}`，逐 ability 样本量 1/5/1/1/1，`local-ops-smoke@1.0.1` faithfulness 保持 `{value:null,n:0,null:1,absent:0}`；同输入复算同一 report_id；gate min accuracy 0.95 拒绝并给 overall `below_min`；gate min faithfulness 0.5 因 null 指标拒绝并给 `ability_metric_missing`（ability:local-ops-smoke@1.0.1）；min accuracy 0.45 + min_samples_per_ability 1 通过并登记。
   - `acc-ability-training-loop-3`：fresh gate-fail 被拒且不设 active；seed42 gate-pass 首次登记 active=A 并写不可变 adapter record（绑定 package_id/dataset_id/package_manifest_sha256/input_files_sha256/config_hash/seed/eval_report_id）；seed43 低分候选在 `max_drop 0.1` 门禁下因 overall `drop_exceeds` 被拒，active 保持 A 且 audit `promotion_blocked` 的 rollback_basis=A；seed43 高分候选通过晋升（previous=A、rollback_basis=A）；`rollback-adapter` 回到 A 并追加 `adapter_rolled_back`；`adapter-status` valid=true、2 adapters、audit 5 条事件顺序完整。
2. 新增 `acceptance.yaml`（3 条 `command-succeeds`）、`specs/ability-training-loop-evidence/spec.md` 与 `tasks.md`。
3. `product-blueprints/ability-training.yaml`：`us-ability-training-loop` 去「规划中」并补 `links.repos/links.changes`；O5 去规划中；version 3、updated 2026-12-29、追加 history v3；故事 `status` 保持 `draft`。

## 判据口径（2026-12-29 实测）

- `acc-ability-training-loop-1` → pass（exit 0）：job `obs-job-5475bcfe1150d802`；run42 `obs-run-d28403c043621c8a`/adapter `obs-adapter-3b41892fa4d5d70a`；seed43 不同 job/run/adapter；blocked/invalid/admission 后变化均在启动前被拒且不产 job/run。
- `acc-ability-training-loop-2` → pass（exit 0）：report `obs-eval-f56343a6f9b94da0`，overall accuracy 0.833333(n9)、faithfulness 0.8(n8/null1)，local-ops-smoke@1.0.1 faithfulness value=null/n=0/null=1；gate below_min / ability_metric_missing / pass 三路实测。
- `acc-ability-training-loop-3` → pass（exit 0）：registry audit 5 条：promotion_blocked → adapter_registered → promotion_blocked → adapter_promoted → adapter_rolled_back，最终 active=A，adapter-status valid=true。

## Non-goals

- 不运行真实 GPU QLoRA/SFT 训练；fixture trainer 仅验证训练作业/run/adapter 证据链契约，fixture adapter 不是可用模型权重。
- 不改 `zhiyantai-internal` 实现、不发布真实 adapter、不写注册中心/审批系统，不自建训练平台。
- 不估算 token/cost/latency；缺失指标保持 null；不自动修泄漏或重切 split。
- 不把故事 `status` 手改为 `verified`；verified 由 Tide gate/verdict 依据场景证据判定。

## Impact

- 脚本：`scripts/test-ability-training-stories.mjs`（新增 training loop 探针场景与确定性 fixture trainer 临时生成）。
- 文档/规格：`openspec/changes/ability-training-loop-evidence/*`、`product-blueprints/ability-training.yaml`。