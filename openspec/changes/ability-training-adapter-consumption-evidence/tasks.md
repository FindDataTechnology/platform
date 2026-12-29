# Tasks

## 1. 场景证据与声明

- [x] 1.1 复用 `scripts/test-ability-training-stories.mjs` 的 `us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-1` 只读探针：A 登记 record 含 `adapter_dir`/`run_dir`/`adapter_manifest_digest` 与 provenance；active=A → 晋升 B → `rollback-adapter` 回 A 三次 `resolve-active-adapter` 均输出 13 键 `active_adapter.json`（`schema=bench-observation-active-adapter.v1`）、`verified_files_digest==adapter_digest`、A→B→A 即时切换且两次 A 逐字节一致、解析只读不复制权重、空 registry 报 `NO_ACTIVE_ADAPTER`
- [x] 1.2 复用 `us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-2`：缺文件 → `ACTIVE_ADAPTER_MISSING`；改权重/新增未记录文件/篡改 manifest → `ACTIVE_ADAPTER_MUTATED`；record/run/active provenance 不一致 → `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`；全部反例 exit 1、`--out` 不写不覆盖、active 指针不变、registry active/audit 与 adapter 文件指纹零变化；显式 rollback `--to B` 后解析恢复成功
- [x] 1.3 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明（target 指向上述两条只读探针命令，`expect: "pass"`）
- [x] 1.4 新增 `specs/ability-training-adapter-consumption-evidence/spec.md` 与本 `tasks.md`

## 2. 蓝图载体登记

- [x] 2.1 `product-blueprints/ability-training.yaml`：`us-ability-training-adapter-consumption` 登记 `links.repos: [zhiyantai-internal]` 与 `links.changes: [ability-training-adapter-consumption-evidence]`；`status` 保持 `draft`；蓝图 `version` 7→8、`updated: 2026-12-30`、history 追加 v8 条目

## 3. 验证（2026-12-30 实测）

- [x] 3.1 `node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-consumption --scenario acc-ability-training-adapter-consumption-1` → `pass us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-1`（exit 0：13 键 active_adapter.json、verified_files_digest=23a41b23020e…==adapter_digest、A→B→A 即时切换且两次 A 逐字节一致、只读指纹不变、空 registry 报 NO_ACTIVE_ADAPTER）
- [x] 3.2 `node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-consumption --scenario acc-ability-training-adapter-consumption-2` → `pass us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-2`（exit 0：ACTIVE_ADAPTER_MISSING / ACTIVE_ADAPTER_MUTATED / ACTIVE_ADAPTER_PROVENANCE_MISMATCH 具名拒绝、`--out` 守卫字节不变且新 out 未创建、整树零变化、rollback --to B 后恢复成功输出 B）
- [x] 3.3 `cd /Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 && /Users/chengsishi/finddata/law-bench-internal/.venv/bin/python -m pytest -q tests/test_bench_obs_runtime.py -k "adapter_consumption or heldout_eval"` → `5 passed, 27 deselected, 8 warnings in 7.69s`（exit 0；上游仓 `git status --short` 空）
- [x] 3.4 `node scripts/check-story-acceptance-decl.mjs ability-training-adapter-consumption-evidence` → `ability-training-adapter-consumption-evidence: 2 scenario declaration(s) valid`（exit 0）
- [x] 3.5 `/opt/homebrew/bin/openspec validate ability-training-adapter-consumption-evidence --strict` → `Change 'ability-training-adapter-consumption-evidence' is valid`（exit 0）
- [x] 3.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → `product-blueprints/ability-training.yaml: OK — 14 story(ies), version 8` + `✔ strict 通过`（exit 0）
- [x] 3.7 `scanRepoGaps({ repoRoot: process.cwd(), blueprint: 'ability-training', limit: 0 })` → `{"noCarrier":0}`（exit 0：实时缺口扫描不再产出 us-ability-training-adapter-consumption 的 no-carrier 候选）
- [x] 3.8 回归探针：`acc-ability-training-loop-3`、`acc-ability-training-heldout-eval-1`、`acc-ability-training-heldout-eval-2` 均 exit 0 输出 `pass …`
- [x] 3.9 `git diff --check` → exit 0（无输出）

## Workflow follow-up

- 归档时把 `specs/ability-training-adapter-consumption-evidence/spec.md` 合并进 `openspec/specs/ability-training-adapter-consumption-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 上游实现位于 `zhiyantai-internal` commit `48e6fca`（`resolve-active-adapter --registry REG --out ACTIVE_JSON`、adapter record 增量 `adapter_dir`/`run_dir`）；真实 GPU 训练/推理权重加载仍不在本 change 范围。
- `us-ability-training-adapter-consumption` 的 `status` 保持 `draft`，本 change 不手改蓝图状态、不自动归档。