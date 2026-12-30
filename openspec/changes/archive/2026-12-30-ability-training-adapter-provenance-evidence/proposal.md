---
lane: fix
stories:
  - us-ability-training-adapter-provenance
---

# Change: ability-training-adapter-provenance-evidence

## Why

蓝图 `ability-training` 的 `us-ability-training-adapter-provenance` 仍是规划项，缺少 adapter 基础模型/tokenizer/PEFT 格式 provenance 的活跃 change 与可复跑场景证据。上游 `zhiyantai-internal` 已在 `src/bench/obs/training_loop.py` 与 `scripts/bench_obs.py` 落实 provenance 契约：训练配置显式声明 `base_model_revision`/`adapter_format`（及可选 `tokenizer`/`tokenizer_revision`），外部 trainer 产出 `adapter_manifest.json`（`bench-observation-adapter-manifest.v1`）并在 run record 记录 `adapter_manifest_digest` 与六键 `adapter_provenance`，manifest 计入 adapter 文件 digest，缺 manifest 或不匹配以 `ADAPTER_MANIFEST_INVALID` 拒绝；adapter registry 的 record/active/adapter-status 暴露四 provenance 字段，并新增 `validate-adapter-registry` 对缺失或篡改报具名 failed_check。本次将该能力登记为 Tide change，并用只读可复跑探针为两条验收场景提供证据（fixture trainer/adapter 只验证契约，不运行真实 GPU 训练，不是可用模型权重）。

## Stories

- `us-ability-training-adapter-provenance` — 作为 r-platform-architect，希望训练配置显式声明 base_model 版本、tokenizer 与 adapter_format，外部 trainer 在 adapter 目录写自描述 adapter_manifest.json，run 与 registry 记录并暴露这些 provenance，缺 manifest 或不匹配时在准入/运行阶段拒绝，以便注册通过的 adapter 可以回答它基于哪个基础模型版本、什么 tokenizer 和什么 PEFT 格式，不把任意文件目录误当成可加载模型权重。

## What Changes

1. 上游 `zhiyantai-internal`（只读基线，本 change 不改其代码）已在 `src/bench/obs/training_loop.py` 与 `scripts/bench_obs.py` 实现契约：
   - `_validate_training_config` 要求非空 `base_model`/`base_model_revision`/`adapter_format` 与整数 `seed`，可选 `tokenizer`/`tokenizer_revision` 为非空字符串或 null；缺失/非法报 `CONFIG_INVALID`（退出码 2、不创建 job 输出目录）；`config_hash` 覆盖完整 canonical config。
   - `run_training_job`（trainer 命令与 prebuilt 目录两条路径）要求 `<adapter_dir>/adapter_manifest.json` 为常规非 symlink 文件且是合法 JSON 对象，`schema=bench-observation-adapter-manifest.v1`，`base_model`/`base_model_revision`/`adapter_format` 与 job config 逐项一致，job config 声明非空 `tokenizer`/`tokenizer_revision` 时 manifest 必须相等，`peft_config` 为对象或 null；违规报 `ADAPTER_MANIFEST_INVALID`（退出码 1）且不写 `training_run.json`，目录不存在报 `ADAPTER_MISSING`；合规 run 顶层写 `adapter_manifest_digest` 与六键 `adapter_provenance`，`evidence.adapter_manifest_digest` 镜像，`adapter.files` 含 `adapter_manifest.json` 并参与 `adapter_digest`/`adapter_id`/`run_id` 推导。
   - `apply_adapter_gate` 先校验 run provenance（缺 `adapter_manifest_digest`、`adapter_provenance` 六键不全或与 `adapter.files['adapter_manifest.json'].sha256` 不一致报 `ADAPTER_MANIFEST_INVALID` 且不写 gate/record/active/audit）；adapter record 暴露六 provenance 字段与 `adapter_manifest_digest`；active 指针、`rollback_adapter`、`rollback_basis`/`preserved_active` 投影携带四字段；audit 事件名/顺序/seq 语义不变。
   - `validate_adapter_registry` 具名检查 `adapter_provenance_present:<id>`、`adapter_manifest_digest_matches:<id>`、`adapter_files_digest_matches:<id>`、`active_provenance_matches`，CLI `validate-adapter-registry --registry <dir>`（valid 退出 0、invalid 退出 1）；`adapter-status` 的 active 与 adapters[] 暴露四字段并复用同一校验。
2. 扩展 `scripts/test-ability-training-stories.mjs`，在 CHECKS 末尾追加 `us-ability-training-adapter-provenance` 两条只读探针（仅写临时目录并清理，不写库、不改上游仓与 obs-training-exports）：
   - `acc-ability-training-adapter-provenance-1`：8 类缺/空/非法 config → `CONFIG_INVALID` 且不产 job 目录；合规 config（minimal/null 可选/full）→ job 保留 provenance 且改 `base_model_revision` 改变 `config_hash`/`job_id`；合规 manifest + fixture trainer → run 含 `adapter_manifest_digest` 与六键 `adapter_provenance`、`adapter.files` 含 manifest 并复算 `adapter_digest`/`adapter_id`/`run_id`，重跑复现，仅改 `peft_config` 即改变摘要；17 例（15 类）manifest 反例 → `ADAPTER_MANIFEST_INVALID` 且不写 `training_run.json`；prebuilt 带 manifest 成功、缺 manifest 拒绝、目录不存在 `ADAPTER_MISSING`。
   - `acc-ability-training-adapter-provenance-2`：registry 5 条审计（seq 1..5）与 A 登记 / B 低分阻止 / B 高分晋升 / rollback 回 A；record、active、`rollback_basis`/`preserved_active`、`adapter-status` 暴露四字段；`validate-adapter-registry` 有效 registry 退出 0 且含具名 provenance 检查；11 类篡改分别报 `adapter_provenance_present:<id>`、`adapter_manifest_digest_matches:<id>`、`adapter_files_digest_matches:<id>`、`active_provenance_matches` 且 `adapter-status` 同失败集；4 类 run provenance 缺失/不一致 → `apply-eval-gate` 报 `ADAPTER_MANIFEST_INVALID` 且不新增 record/不动 active/不追加审计。
3. 新增 `acceptance.yaml`（2 条 `command-succeeds`）、`specs/ability-training-adapter-provenance-evidence/spec.md` 与 `tasks.md`。
4. `product-blueprints/ability-training.yaml`：`us-ability-training-adapter-provenance` 补 `links.repos: [zhiyantai-internal]` 与 `links.changes: [ability-training-adapter-provenance-evidence]`；version 7→8 并补 history v8；故事 `status` 保持 `draft`，验收文案不变。

## 判据口径（2026-12-30 实测）

- `acc-ability-training-adapter-provenance-1` → pass（exit 0）：8 类非法 config 均 `CONFIG_INVALID`（exit 2）且不建 job 目录；合规 run 的 `adapter_manifest_digest=e001aadc4fce…`、六键 `adapter_provenance`、manifest 计入 `adapter.files`/`adapter_digest`/`adapter_id`/`run_id` 且复算一致；重跑复现，仅改 `peft_config` 改变摘要/ID；17 例（15 类）manifest 反例全部 `ADAPTER_MANIFEST_INVALID` 且无 `training_run.json`；prebuilt 正反例与 `ADAPTER_MISSING` 均符合。
- `acc-ability-training-adapter-provenance-2` → pass（exit 0）：registry audit 5 条（promotion_blocked→adapter_registered→promotion_blocked→adapter_promoted→adapter_rolled_back，seq 1..5）；`validate-adapter-registry` valid=true/`failed_checks=[]`/adapter_count=2/audit_count=5；11 类篡改分别触发具名 failed_check 且 `adapter-status` 同失败集；4 类 run provenance 破坏被 `apply-eval-gate` 拒绝且 registry 无变化。

## Non-goals

- 不运行真实 GPU QLoRA/SFT 训练，不验证 adapter 权重可加载性或推理效果；fixture trainer/adapter 只验证契约，不是可用模型权重。
- 不引入模型注册中心、下载器、审批系统或 PEFT/tokenizer 库依赖，不解析或转换真实 PEFT 权重文件。
- 不固定 `adapter_format` 的封闭枚举（只要求非空字符串并与 manifest 一致），不强制特定基础模型厂商或 tokenizer 命名规范。
- 不改变 package admission、trainer 失败语义、eval report 指标计算与 gate 阈值裁决。
- 不改变 adapter registry 既有 audit 事件名、事件顺序与 seq 连续递增语义；不删除或改写既有 adapter record、eval report 与 gate record。
- 不覆盖外部 evaluator 执行契约（run-eval）与 active adapter 消费解析（resolve-active-adapter）范围。
- 不把故事 `status` 手改为 `verified`；verified 由 Tide gate/verdict 依据场景证据判定。

## Impact

- 脚本：`scripts/test-ability-training-stories.mjs`（追加 adapter provenance 两条场景探针与两个 helper；既有 loop/heldout-eval 探针不改）。
- 文档/规格：`openspec/changes/ability-training-adapter-provenance-evidence/*`、`product-blueprints/ability-training.yaml`。
- 上游 `zhiyantai-internal` 代码不在本仓改动范围（契约已在只读基线核对与 pytest 覆盖）。