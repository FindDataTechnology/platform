---
lane: fix
stories:
  - us-ability-training-adapter-consumption
---

# Change: ability-training-adapter-consumption-evidence

## Why

蓝图 `us-ability-training-adapter-consumption` 的 active adapter 只读消费解析已由上游 `zhiyantai-internal` v30（commit `48e6fca`）实现：`resolve-active-adapter --registry REG --out ACTIVE_JSON` 按 registry active 指针重新核对 active.json、adapter record、training_run.json、adapter_manifest.json 与 adapter_dir 内全部文件摘要，成功时确定性写出 13 键 `schema=bench-observation-active-adapter.v1` 的 active_adapter.json，文件缺失、内容或摘要漂移、provenance 不一致分别以 `ACTIVE_ADAPTER_MISSING` / `ACTIVE_ADAPTER_MUTATED` / `ACTIVE_ADAPTER_PROVENANCE_MISMATCH` fail-closed，且解析只读不改 registry/active/audit、不复制权重。此前 Tide Sprint 的 pkt-001 已把两条只读场景探针落到 `scripts/test-ability-training-stories.mjs`，但缺少与本故事绑定的活跃 evidence change 与蓝图 `links.changes`，导致故事在实时缺口扫描中仍是无载体缺口。本 change 登记可复跑场景证据并补齐蓝图载体链接。

## Stories

- `us-ability-training-adapter-consumption` — 作为 r-runtime-engineer，希望通过只读解析命令拿到当前 active adapter 的已校验目录与加载参数（基础模型版本、tokenizer、adapter_format、peft_config、文件与 manifest digest），回滚后下一次解析自动切回旧 adapter，文件缺失或篡改时 fail-closed，以便注册通过的 adapter 能按统一契约被消费侧加载，切换与回滚不靠改配置，也不会把损坏或来历不明的目录交给推理运行时。

## What Changes

1. 复用 `scripts/test-ability-training-stories.mjs` 已有的 `us-ability-training-adapter-consumption` 两条只读探针（输出仅写临时目录，在临时 registry 上运行上游 CLI 的 `apply-eval-gate` / `rollback-adapter` / `resolve-active-adapter`，不写库、不改上游仓、不改 `obs-training-exports`）：
   - `acc-ability-training-adapter-consumption-1`：A 登记 record 含 `adapter_dir`、`run_dir`、`adapter_manifest_digest` 与 provenance；依次在 active=A、晋升 B 后、`rollback-adapter` 回 A 后执行 `resolve-active-adapter --registry REG --out ACTIVE_JSON`，均写出 `schema=bench-observation-active-adapter.v1` 的 13 键 `active_adapter.json`（`adapter_id`、`adapter_digest`、`run_id`、`adapter_dir`、`base_model`、`base_model_revision`、`tokenizer`、`tokenizer_revision`、`adapter_format`、`peft_config`、`adapter_manifest_digest`、`verified_files_digest`），字段与 record/run/manifest 一致、`verified_files_digest==adapter_digest` 且等于对 adapter_dir 文件重算摘要；解析结果随 active 指针即时变化（A→B→A）且同一 active 下重复输出字节一致；解析只读，不修改 registry/active/audit、不复制权重；空 registry 报 `NO_ACTIVE_ADAPTER`。
   - `acc-ability-training-adapter-consumption-2`：active adapter 目录删除文件（`weights.bin` / `adapter_manifest.json`）报 `ACTIVE_ADAPTER_MISSING`；修改权重内容、新增未记录文件、篡改 `adapter_manifest` 字节报 `ACTIVE_ADAPTER_MUTATED`；adapter record 与 run/manifest/active provenance 不一致报 `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`；均非零退出、不写出或覆盖 `active_adapter.json`、不自动改动 active 指针，失败前后 registry active/audit 与 adapter 文件指纹不变；失败后对另一有效已登记 adapter 执行 `rollback-adapter` 再解析恢复成功。
2. 新增 `acceptance.yaml`（2 条 `command-succeeds`）、`specs/ability-training-adapter-consumption-evidence/spec.md` 与 `tasks.md`。
3. `product-blueprints/ability-training.yaml`：`us-ability-training-adapter-consumption` 补 `links.repos: [zhiyantai-internal]` 与 `links.changes: [ability-training-adapter-consumption-evidence]`；故事 `status` 保持 `draft`，`verified` 由 Tide gate/verdict 判定。

## 判据口径（2026-12-30 实测）

- `acc-ability-training-adapter-consumption-1` → pass（exit 0）：active=A / 晋升 B / rollback 回 A 三次解析均成功输出 13 键 active_adapter.json，A→B→A 即时切换且两次 A 逐字节一致，`verified_files_digest==adapter_digest` 且等于 JS 重算摘要；解析只读（registry/adapter 指纹不变、只新增 `--out`）；空 registry 报 `NO_ACTIVE_ADAPTER`。
- `acc-ability-training-adapter-consumption-2` → pass（exit 0）：缺文件 → `ACTIVE_ADAPTER_MISSING`；改权重/新增文件/篡改 manifest → `ACTIVE_ADAPTER_MUTATED`；record/run/active provenance 不一致 → `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`；全部反例 exit 1、`--out` 守卫字节不变且新 out 未创建、active 指针不变、registry 与 adapter 指纹零变化；显式 `rollback-adapter --to B` 后解析恢复成功。
- 上游 `pytest -q tests/test_bench_obs_runtime.py -k "adapter_consumption or heldout_eval"` → 5 passed，0 failed。

## Non-goals

- 不新增上游实现；不修改 `resolve-active-adapter`、adapter registry 或探针逻辑；不运行真实 GPU 训练或真实推理权重加载。
- 不把故事 `status` 手改为 `verified`；不自动归档本 change；不改历史归档或台账。

## Impact

- 脚本：`scripts/test-ability-training-stories.mjs`（复用 pkt-001 已落地的两条只读 adapter-consumption 探针，无新增上游改动）。
- 文档/规格：`openspec/changes/ability-training-adapter-consumption-evidence/*`、`product-blueprints/ability-training.yaml`。