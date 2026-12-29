# pkt-001 design · 设计映射：Adapter 基础模型/格式 provenance（us-ability-training-adapter-provenance）

- 阶段：spec-driven 第 2/5 阶段 · design（设计映射 / 契约设计）
- 规格真源：`docs/tide/sprints/run-ability-training-20261230-024458-1/pkt-001-spec/instance.json`（v1.0.0，status=review）
- 基线：paas-tide 工作树 `837040bb5c`（specify 提交，父基线 `dd00bf96c5` 当前主线 v7）；上游只读基线 `zhiyantai-internal-ability-obs-20261229` @ `48e6fca`（branch `feat/ability-obs-training-20261229`，clean；其中 provenance 契约 `93d3eb3` 已在 `origin/main`，`48e6fca` 为本地领先 1 个的 v30 消费解析提交）；Python `/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python`（3.12.13）；v24 ready 包 `obs-training-exports/2026-12-29-ability-v24-ready-package`
- 阶段结论：设计逐条覆盖 `REQ-PROV-01..07` 与 9 个接口契约；上游 provenance 实现已在只读基线中核对一致（本包不改上游代码），本包只新增两条只读可复跑探针、证据 change 与蓝图双侧登记；兼容/迁移风险全部有结论（§6）；无阻塞性未决项。

## 1. 现状基线（实测）

| 事实 | 值 / 位置 |
| --- | --- |
| 规格对象机检 | `validateObjectDocument` → `status=present`、`detail=对象实例有效（doc-spec-driven-spec@1.0.0 · review）`、`errors=[]` |
| 蓝图基线 | `product-blueprints/ability-training.yaml` v7（14 stories，strict 通过）；`us-ability-training-adapter-provenance` 在 L257 起，`status: draft`，尚无 `links`；`history` 顶部为 v7（L361-366） |
| 本仓探针脚本 | `scripts/test-ability-training-stories.mjs`（1977 行）：`CHECKS` 表 L368 起（现有 lineage/export/readiness/agentic/package-integrity/loop/heldout-eval 共 13 个场景，**无** provenance 场景；实跑 provenance 场景退出码 2 `unknown scenario`）；helper：`canonicalJson` L253、`sha256Hex` L265、`loopTrainer` L269-302（**已**写合规 `adapter_manifest.json`，`peft_config: null`）、`setupLoop` L304-338（**已**含 `base_model_revision`/`adapter_format`）、`buildLoopReport` L340、`applyLoopGate` L346-366；`CHECKS` 结束 `};` 在 L1952 |
| 上游契约模块 | `zhiyantai-internal-ability-obs-20261229/src/bench/obs/training_loop.py`（2598 行）：schema 常量 L44-50（`ADAPTER_MANIFEST_SCHEMA="bench-observation-adapter-manifest.v1"` L46、`ADAPTER_RECORD_SCHEMA` L49、`ADAPTER_REGISTRY_SCHEMA` L50、`TRAINING_RUN_SCHEMA` L45、`TRAINING_JOB_SCHEMA` L44）、`ADAPTER_PROVENANCE_KEYS` 六键 L52-59、`ADAPTER_ACTIVE_PROVENANCE_KEYS` 四键 L60-65、`_SHA256_HEX_RE=^[0-9a-f]{64}$` L66、`TRAINING_JOB_POLICY` L68、`TRAINING_RUN_POLICY` L74、`ADAPTER_REGISTRY_POLICY` L102 |
| 配置准入现状 | `_validate_training_config` L297-327：`base_model`/`base_model_revision`/`adapter_format` 必须非空字符串，`tokenizer`/`tokenizer_revision` 非空字符串或 null，`seed` 为 int（非 bool），`hyperparameters` 为对象或 null；`canonical=json.loads(_canonical_json(config))`，`config_hash=sha256(_canonical_json(canonical))`；`build_training_job` L329-390 先校验 config 再 `admit_training_package` 并在 L382-388 才写 `training_job.json`（`config` 写 canonical config）→ 违规 `CONFIG_INVALID` 不建 `--out` |
| manifest 校验现状 | `_validate_adapter_manifest` L453-522：拒 symlink/非普通文件/非 UTF-8 JSON/非对象/schema 不符/缺三必填（须与 job config 严格相等）/可选字段类型或与 job config 不等/`peft_config` 非对象且非 null → `ADAPTER_MANIFEST_INVALID`；返回 `{adapter_manifest_digest: sha256(原始字节), adapter_provenance: 六键}`；`run_training_job` L593-717 在 L665 调用、L690-713 组 run 文档、L716 才写 `training_run.json`；`adapter_dir` 不存在在 L663 报 `ADAPTER_MISSING` |
| 摘要/ID 公式现状 | `_adapter_files` L433-447：`rglob("*")` 跳过 symlink/非文件，相对 POSIX 路径 → `{sha256, bytes}`；digest = `sha256(_canonical_json({相对路径: sha256}))`；`adapter_id = "obs-adapter-" + digest[:16]`、`run_id = "obs-run-" + sha256(_canonical_json({schema, job_id, adapter_digest}))[:16]`（L666-675）；`adapter.files` 含 `adapter_manifest.json` 条目，`evidence.adapter_manifest_digest` L687 镜像顶层 L707 |
| apply-eval-gate 现状 | `apply_adapter_gate` L1937-2154：L1949 `_verify_run_adapter(run)` → L1950 `_validate_run_provenance(run)`（L524-566 校验 digest 64 位小写 hex、`adapter_provenance` 六键齐全且三必填非空、`adapter.files['adapter_manifest.json'].sha256 == adapter_manifest_digest`，否则 `ADAPTER_MANIFEST_INVALID`）发生在读 report/gate、写 gate/record/active/audit 之前；record 构造 L2046-2078 含六 provenance 字段与 `adapter_manifest_digest`；`new_active` L2105-2120 含四字段；`_active_projection` L1918-1935 含 `ADAPTER_ACTIVE_PROVENANCE_KEYS`，供 `promotion_blocked` 的 `preserved_active`/`rollback_basis` 与 `adapter_promoted` 的 `rollback_basis` 携带四字段；`rollback_adapter` L2157-2218 从目标 record 重建 active 含四字段；audit 事件名与 `next_seq=max(seq)+1` 语义不变 |
| 校验/状态现状 | `validate_adapter_registry` L2220-2337：具名检查 `adapter_provenance_present:<id>`（L2269-2273）、`adapter_manifest_digest_matches:<id>`（L2276-2282）、`adapter_files_digest_matches:<id>`（L2283-2300，按 `adapter_files` 全量 sha 映射重算 canonical digest 对比 `adapter_digest`）、`active_provenance_matches`（L2309-2324）；`registry_status` L2339-2365 输出 `schema=bench-observation-adapter-registry-status.v1`、`valid`/`failed_checks`/`active`/`adapters[]`（四项 provenance 字段）/`audit` |
| CLI 面现状 | `scripts/bench_obs.py`：`_loop_exit_code` L501-511（usage codes 集合含 `CONFIG_INVALID` → 2；其余 1）；`cmd_prepare_training_job` L513-527、`cmd_run_training_job` L530-545、`cmd_apply_eval_gate` L574-589、`cmd_rollback_adapter` L591-601、`cmd_adapter_status` L603-611（valid→0/1）、`cmd_validate_adapter_registry` L613-616（valid→0/1）；子命令注册 L983 prepare / L996 run / L1039 apply / L1051 rollback / L1060 adapter-status / L1067 validate-adapter-registry |
| 上游测试现状 | `tests/test_bench_obs_runtime.py`：v29 provenance 段在 `test_training_rows_split_dedupe_comparability_and_validation` L4834 起（v29 注释 L6504 起，覆盖 config/manifest/run/registry/validate 与篡改）；`test_heldout_eval_*` 3 个（L7720/7977/8205）；`test_adapter_consumption_*` 2 个（L8584/8849） |
| 实测基线 | ① 上游 pytest `-k "training_rows_split_dedupe_comparability_and_validation or adapter_consumption or heldout_eval"` → `6 passed, 26 deselected`；② `node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-3` → `pass`（exit 0）；③ `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → version 7 / 14 stories / strict 通过 |
| v24 包身份 | `package_id=obs-pkg-2da2df50bb509089`、`dataset_id=obs-train-e2b7a74f7a2c24f2`、`readiness=ready`、9 行（train 5 / validation 1 / test 3）、5 个 ability key |

## 2. 模块与函数映射（规格 → 代码）

### 2.1 上游仓库 `zhiyantai-internal-ability-obs-20261229`（只读基线，本包不改代码）

| 规格条目 | 模块 / 函数 / 常量 | 现状核对结论 |
| --- | --- | --- |
| REQ-PROV-01 | `training_loop.py` `_validate_training_config`（L297-327）+ `build_training_job`（L329-390）+ `bench_obs.py` `cmd_prepare_training_job`（L513-527）/ `_loop_exit_code`（L501-511） | 已实现：三必填非空字符串、可选非空字符串或 null、`CONFIG_INVALID` exit 2、校验先于写盘（`--out` 不创建）；`config` 原样（canonical）写入 job、`config_hash` 覆盖全 config、`job_id` 含 `config_hash`。**无需改动** |
| REQ-PROV-02 | `training_loop.py` `_validate_adapter_manifest`（L453-522）+ `run_training_job`（L593-717，L665 调用、L716 写盘）+ `_adapter_files`（L433-447） | 已实现：非 symlink 常规文件、UTF-8 JSON 对象、`schema` 精确匹配、三必填严格等于 job config、可选字段类型与相等规则、`peft_config` 对象或 null；全部 `ADAPTER_MANIFEST_INVALID`（exit 1）；目录不存在 `ADAPTER_MISSING`（exit 1）；校验/计算均在写 `training_run.json` 之前。**无需改动** |
| REQ-PROV-03 | `training_loop.py` `run_training_job` L665-716（`manifest_info`、六键 `adapter_provenance`、顶层 `adapter_manifest_digest`、`evidence.adapter_manifest_digest`、`adapter.files`、`adapter_id`/`run_id` 公式） | 已实现且与规格公式逐项一致；manifest 文件参与 `_adapter_files` → 计入 `adapter.files`/`adapter_digest`/`adapter_id`/`run_id`；无时间戳/随机字段，重跑确定性一致。**无需改动** |
| REQ-PROV-04 | `training_loop.py` `_validate_run_provenance`（L524-566）+ `apply_adapter_gate`（L1937-2154，L1949-1950 先校验）+ `_active_projection`（L1918-1935）+ `rollback_adapter`（L2157-2218） | 已实现：门禁前校验 64 位 digest、六键与非空三必填、manifest 文件 sha 匹配，失败 `ADAPTER_MANIFEST_INVALID` 且不写 gate/record/active/audit；record/active/preserved_active/rollback_basis/rollback 后 active 均带四字段；audit 事件名与 seq 语义不变。**无需改动** |
| REQ-PROV-05 | `training_loop.py` `validate_adapter_registry`（L2220-2337）+ `registry_status`（L2339-2365）+ `bench_obs.py` `cmd_adapter_status`（L603-611）/ `cmd_validate_adapter_registry`（L613-616） | 已实现：四项具名检查、`valid`/`failed_checks`/`checks`/`active`/`adapter_count`/`audit_count`/`warnings` 输出、status 的 active 与 adapters[] 四字段、valid→0/1；`registry_status` 直接复用 `validate_adapter_registry` 保证 failed_checks 一致。**无需改动** |
| REQ-PROV-06 | 本仓 `scripts/test-ability-training-stories.mjs`（§2.2） | **新增 2 个 CHECKS 场景 + 2 个新 helper + 头部注释一行**；不改既有场景与 helper |
| REQ-PROV-07 | 本仓 `openspec/changes/ability-training-adapter-provenance-evidence/*` + `product-blueprints/ability-training.yaml`（§2.2） | **新增证据 change + 蓝图双侧登记**；不改故事 status 与验收文案 |

### 2.2 本仓 `paas-tide` 工作树（本包改动清单）

| 规格条目 | 文件 / 位置 | 变更 |
| --- | --- | --- |
| REQ-PROV-06 | `scripts/test-ability-training-stories.mjs` 文件头注释（L3-11） | 增补一行 `//   · us-ability-training-adapter-provenance（acc-ability-training-adapter-provenance-1/2）` |
| REQ-PROV-06 | 同文件 import（L23-33） | 在 `node:fs` import 增补 `mkdirSync`（`createHash`/`cpSync`/`readdirSync`/`readFileSync`/`existsSync`/`writeFileSync` 已在） |
| REQ-PROV-06 | 同文件 helper 区（建议插在 `applyLoopGate` L346-366 之后、`const CHECKS` L368 之前） | 新增 `writeProvenanceTrainer(tmp, name, mutation)`（写一个参数化 fixture trainer 脚本 + mutation JSON 文件，返回 CLI 命令串）与 `expectRunRejected(tmp, label, jobDir, trainerCommand, expectedCode)`（独立 adapter/out 目录跑 `run-training-job`，断言 exit 1、stderr 含错误码、无 `training_run.json`）；其余局部助手（`writeProvConfig`、`tamperRegistry`、`writeRecord`、`makeRunCopy`、`expectInvalidRegistry` 等）放在场景闭包内 |
| REQ-PROV-06 | 同文件 `CHECKS` 对象末尾（L1723-1952 现有 `us-ability-training-heldout-eval.acc-ability-training-heldout-eval-2` 之后、L1952 `};` 之前） | 追加 `"us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-1"` 与 `"...-2"` 两条场景；**不重排/不改写既有条目**，降低并行包同文件 CHECKS 冲突（上次同一文件曾发生 CHECKS 合并冲突 `a4d1ce8075`） |
| REQ-PROV-07 | `openspec/changes/ability-training-adapter-provenance-evidence/` | 新增 `.openspec.yaml`（`schema: spec-driven`、`created: 2026-12-30`）、`acceptance.yaml`（2 条 `command-succeeds`）、`proposal.md`（frontmatter `lane: fix` + `stories: [us-ability-training-adapter-provenance]`，正文含 `## Stories`）、`specs/ability-training-adapter-provenance-evidence/spec.md`、`tasks.md` |
| REQ-PROV-07 | `product-blueprints/ability-training.yaml` | 仅四处最小改动：① `version: 7 → 8`（L24）；② 故事 `status: draft` 后插入 `links: {repos: [zhiyantai-internal], changes: [ability-training-adapter-provenance-evidence]}`（L257-273 块内）；③ `history:`（L361）顶部插入 v8 条目；④ `updated: 2026-12-30` 保持不变。**不改**故事/验收文案/status/其他故事 |
| — | `docs/tide/sprints/run-ability-training-20261230-024458-1/pkt-001-design.md` | 新增（本文件） |

不新建独立模块；不改上游 `zhiyantai-internal` 代码/测试；不改既有 loop/heldout 探针或 helper（当前 main 的 `loopTrainer`/`setupLoop` 已满足 v29 provenance 契约，loop-1/2/3 基线实跑已绿）。

## 3. 数据契约（实现按此逐字对齐；全部复用上游既有实现，不新造字段）

### 3.1 训练配置 provenance（`prepare-training-job --package DIR --config FILE --out DIR`）

`config` 为 JSON 对象，`prepare-training-job` 先 `_validate_training_config` 再准入/写盘：

| 字段 | 约束 | 违规 |
| --- | --- | --- |
| `base_model` | 非空字符串（`str` 且 `strip()` 非空） | `CONFIG_INVALID` |
| `base_model_revision` | 必填、非空字符串 | `CONFIG_INVALID`（exit 2） |
| `adapter_format` | 必填、非空字符串（不封闭枚举） | `CONFIG_INVALID`（exit 2） |
| `tokenizer` / `tokenizer_revision` | 可选；出现时必须为非空字符串或 `null` | `CONFIG_INVALID`（exit 2） |
| `seed` | int 且非 bool（既有） | `CONFIG_INVALID` |
| `hyperparameters` | 对象或 null（既有） | `CONFIG_INVALID` |

- 输出 `training_job.json`（`schema=bench-observation-training-job.v1`）的 `config` = `json.loads(_canonical_json(config))`（显式 `null` 保留、缺省键省略）；`config_hash = sha256(canonical_json(canonical_config))`；`job_id = "obs-job-" + sha256(canonical_json({schema, package_id, dataset_id, package_manifest_sha256, input_files_sha256, config_hash, seed}))[:16]`。
- 失败副作用：`CONFIG_INVALID` 在任何写盘前抛出 → CLI stderr 输出 `prepare-training-job: {"code":"CONFIG_INVALID",...}`、exit 2、**不创建 `--out` 目录**。

### 3.2 `adapter_manifest.json`（`<adapter_dir>/adapter_manifest.json`）

| 字段 | 规则 | 违规 |
| --- | --- | --- |
| 文件 | 常规文件、非 symlink；缺失/目录/symlink 均拒绝 | `ADAPTER_MANIFEST_INVALID`（exit 1） |
| JSON | UTF-8 解码 + `json.loads` 成功且为对象 | `ADAPTER_MANIFEST_INVALID` |
| `schema` | 严格等于 `bench-observation-adapter-manifest.v1` | `ADAPTER_MANIFEST_INVALID` |
| `base_model` / `base_model_revision` / `adapter_format` | 非空字符串且与 `training_job.json.config` 对应字段严格相等 | `ADAPTER_MANIFEST_INVALID` |
| `tokenizer` / `tokenizer_revision` | 可选；出现时必须为非空字符串或 `null`；当 job config 对应值为非空字符串时必须相等（job config 缺省/null 时 manifest 可为 null 或任意非空字符串） | `ADAPTER_MANIFEST_INVALID` |
| `peft_config` | 可选；必须为 JSON 对象或 `null`（缺省按 `null`） | `ADAPTER_MANIFEST_INVALID` |

- `adapter_manifest_digest = sha256(manifest 原始字节)`；`adapter_provenance` 恰含六键 `base_model`、`base_model_revision`、`tokenizer`、`tokenizer_revision`、`adapter_format`、`peft_config`（取自 manifest，缺省 nullable 为 `null`）。
- 失败副作用：`run_training_job` 在写 `training_run.json` 前抛出 → CLI stderr `run-training-job: {"code":"ADAPTER_MANIFEST_INVALID",...}`、exit 1、**不写 `training_run.json`**；`--adapter-dir` 非目录（prebuilt 模式）报 `ADAPTER_MISSING`、exit 1、不写 `training_run.json`。

### 3.3 `training_run.json`（`schema=bench-observation-training-run.v1`）provenance 与摘要

| 键 | 值 / 公式 |
| --- | --- |
| `adapter_manifest_digest` | `sha256(adapter_manifest.json 原始字节)`（64 位小写 hex） |
| `evidence.adapter_manifest_digest` | 与顶层同值 |
| `adapter_provenance` | 恰六键：`base_model`、`base_model_revision`、`tokenizer`、`tokenizer_revision`、`adapter_format`、`peft_config`（来自 manifest；三必填与 job config 相等） |
| `adapter.files["adapter_manifest.json"]` | `{"sha256": <同上> , "bytes": <manifest 字节数>}` |
| `adapter.adapter_digest` | `sha256(canonical_json({相对路径: sha256} for adapter.files 全量条目))`（含 `adapter_manifest.json`） |
| `adapter.adapter_id` | `"obs-adapter-" + adapter_digest[:16]` |
| `run_id` | `"obs-run-" + sha256(canonical_json({"schema": TRAINING_RUN_SCHEMA, "job_id": job_id, "adapter_digest": adapter_digest}))[:16]` |

- 同 job + 同 manifest 重跑必须复现相同 `run_id`/`adapter_id`/`adapter_digest`/`adapter_manifest_digest`/`adapter_provenance`；仅修改 manifest 的 `peft_config`（如 `{peft_type:"LORA", r:16}`）必须改变 `adapter_manifest_digest` → `adapter_digest` → `adapter_id` → `run_id`。

### 3.4 adapter record / active / rollback 投影（`apply-eval-gate` / `rollback-adapter`）

- `apply-eval-gate` 先 `_load_training_run` → `_verify_run_adapter` → `_validate_run_provenance`（4 类破坏：缺 `adapter_manifest_digest`、缺 `adapter_provenance`、六键缺一、digest 与 `adapter.files['adapter_manifest.json'].sha256` 不等 → `ADAPTER_MANIFEST_INVALID` exit 1，**不写任何 gate/record/active/audit**）。
- 通过门禁写入的 `adapters/<adapter_id>.json`（`schema=bench-observation-adapter.v1`）**新增暴露**：顶层 `base_model`、`base_model_revision`、`tokenizer`、`tokenizer_revision`、`adapter_format`、`peft_config`、`adapter_manifest_digest`（取值同 run 的 `adapter_provenance` / `adapter_manifest_digest`）；既有 `adapter_dir`/`run_dir` 等字段保持。
- `active.json`、返回 payload 的 `active`、`promotion_blocked` 的 `preserved_active`/`rollback_basis`、`adapter_promoted` 的 `rollback_basis`、`rollback-adapter` 写出的 `active` 与返回 `active` 均携带四字段：`base_model`、`base_model_revision`、`adapter_format`、`adapter_manifest_digest`（`_active_projection` 投影）。
- audit 事件名/顺序/`seq` 连续递增语义不变：fresh gate-fail → `promotion_blocked`(seq1)；A 首次通过 → `adapter_registered`(seq2)；B 低分被 `max_drop` 阻止 → `promotion_blocked`(seq3)；B 高分晋升 → `adapter_promoted`(seq4)；`rollback-adapter` → `adapter_rolled_back`(seq5)。

### 3.5 `adapter-status` 与 `validate-adapter-registry`

- `validate-adapter-registry --registry DIR` 输出 JSON：`{valid, failed_checks, checks[{name, ok, detail?}], warnings, active, adapter_count, audit_count}`；`valid=true` exit 0，`valid=false` exit 1。每个 adapter 必查具名检查：
  - `adapter_provenance_present:<id>`：record 的 `base_model`/`base_model_revision`/`adapter_format` 为非空字符串且 `adapter_manifest_digest` 为 64 位小写 hex；
  - `adapter_manifest_digest_matches:<id>`：`record.adapter_manifest_digest === record.adapter_files["adapter_manifest.json"].sha256`；
  - `adapter_files_digest_matches:<id>`：由 `record.adapter_files` 全量 `{name: sha256}` 重算 canonical digest 等于 `record.adapter_digest`；
  - active 存在时：`active_provenance_matches`：active 与当前 active record 的 `base_model`/`base_model_revision`/`adapter_format`/`adapter_manifest_digest` 逐项一致（且三必填非空、digest 为 64 hex）。
- `adapter-status --registry DIR` 输出 `schema=bench-observation-adapter-registry-status.v1`：`registry_dir`、`valid`、`failed_checks`、`active`（含四字段）、`adapters[]`（每项含 `adapter_id`、`adapter_digest`、`run_id`、`package_id`、`dataset_id`、`eval_report_id`、`base_model`、`base_model_revision`、`adapter_format`、`adapter_manifest_digest`）、`audit`；`valid` 由同一 `validate_adapter_registry` 计算，valid→exit 0 / invalid→exit 1，`failed_checks` 与 validate 完全一致。

### 3.6 错误码与退出码契约面

| 情形 | 错误码 | 退出码 | 副作用 |
| --- | --- | --- | --- |
| `prepare-training-job` config 缺/非法 provenance 字段 | `CONFIG_INVALID` | 2 | stderr 含 `CONFIG_INVALID`；不创建 `--out` |
| `run-training-job` manifest 缺失/非法/schema 不符/字段不一致/可选/peft_config 非法 | `ADAPTER_MANIFEST_INVALID` | 1 | stderr 含 `ADAPTER_MANIFEST_INVALID`；不写 `training_run.json` |
| `run-training-job` adapter 目录不存在（prebuilt） | `ADAPTER_MISSING` | 1 | 不写 `training_run.json` |
| `apply-eval-gate` run provenance 缺失/不完整/digest 不一致 | `ADAPTER_MANIFEST_INVALID` | 1 | 不写 `--out` gate、不新增 record、不动 `active.json`、不追加 audit |
| `validate-adapter-registry`/`adapter-status` 校验失败（缺失/篡改） | —（JSON `valid=false` + `failed_checks`） | 1 | 只读；两者 `failed_checks` 一致 |

### 3.7 证据 change 与蓝图双侧登记（REQ-PROV-07）

- `openspec/changes/ability-training-adapter-provenance-evidence/acceptance.yaml`：`story-evidence-binding` 格式，2 条 scenario：
  - `story: us-ability-training-adapter-provenance`、`scenario: acc-ability-training-adapter-provenance-1`、`kind: command-succeeds`、`target: node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-provenance --scenario acc-ability-training-adapter-provenance-1`、`expect: "pass"`；
  - 同结构 `acc-ability-training-adapter-provenance-2`。
- `proposal.md`：frontmatter 含 `lane: fix` 与 `stories:\n  - us-ability-training-adapter-provenance`；正文含 `## Stories`（列出故事一句话），并写明范围/变更/非目标/影响与判据口径（实测值以 implement/verify 实跑结果为准，不预写未测数字）。
- `product-blueprints/ability-training.yaml`：`us-ability-training-adapter-provenance` 在 `links` 登记 `repos: [zhiyantai-internal]` 与 `changes: [ability-training-adapter-provenance-evidence]`；`status` 保持 `draft`；两条验收场景 `given/when/then` 文案逐字不变；为满足 `checkVersionMonotonic`，`version` 抬到 8 并在 `history` 顶部补 v8 条目。
- 机检约束（实测代码）：`lib/story-evidence-decl.js` `validateAcceptanceDecl` L112-133 要求蓝图故事 `links.changes` 已含 `changeId`，否则 `ACCEPTANCE_RELATION_UNREGISTERED`；`lib/blueprint-rules.js` L668-718 对内容变更但 `version` 未递增报 `VERSION_NOT_BUMPED`、对 `version>1` 无同版本 history 条目报 `BLUEPRINT_HISTORY_CURRENT_MISSING`（`--strict` 下均为错误）。

## 4. 调用链 / 数据流

### 4.1 `prepare-training-job`（上游，只读复用）

`cmd_prepare_training_job`（bench_obs.py L513-527）→ `obs_loop.build_training_job`（training_loop.py L329）→ `_validate_training_config`（L297；`CONFIG_INVALID` 在任何写盘前）→ `admit_training_package`（L210，验证 ready 包）→ 计算 `config_hash`/`job_id` → 组装 `training_job.json` → 仅在最后 `_write_json(job_path, document)`（L388）。

### 4.2 `run-training-job`（上游，只读复用）

`cmd_run_training_job`（L530-545）→ `run_training_job`（L593）：
1. `_load_training_job` + `_assert_job_package_unchanged`（包未变）。
2. trainer 命令模式：建 `adapter_dir`、注入 `BENCH_OBS_*` 环境变量执行命令，失败 `TRAINER_FAILED`；prebuilt 模式：跳过命令执行。
3. `if not adapter_path.is_dir(): ADAPTER_MISSING`（L663）。
4. `_validate_adapter_manifest(adapter_path, job_config)`（L665 → L453-522），任一违规 `ADAPTER_MANIFEST_INVALID`，流程终止、未写 `training_run.json`。
5. `_adapter_files(adapter_path)` 重算含 `adapter_manifest.json` 的全量文件摘要与 `adapter_digest`。
6. 计算 `adapter_id`/`run_id`，组装 run 文档（顶层 `adapter_manifest_digest`、六键 `adapter_provenance`、`evidence.adapter_manifest_digest` 等）。
7. `_write_json(run_path, document)`（L716）→ CLI stdout 打印 run JSON → exit 0。

### 4.3 `apply-eval-gate` / `rollback-adapter`（上游，只读复用）

`apply_adapter_gate`（L1937）：`_load_training_run` → `_verify_run_adapter`（L1949）→ `_validate_run_provenance`（L1950，失败即 `ADAPTER_MANIFEST_INVALID`，早于所有写盘）→ 读 report/gate/registry/baseline → `evaluate_adapter_gate` → 写 gate/report → blocked：写 `promotion_blocked`（`preserved_active`/`rollback_basis` = `_active_projection(active)` 四字段）→ passed：构造含 provenance 的 record 写 `adapters/<id>.json`、构造含四字段的 `new_active` 写 `active.json`、追加 `adapter_registered`/`adapter_promoted`（`rollback_basis` = 旧 active 四字段）→ 返回 payload（`adapter`、`active`）。
`rollback_adapter`（L2157）：读 registry → 目标 record → 以目标 record 的 `base_model`/`base_model_revision`/`adapter_format`/`adapter_manifest_digest` 写 `active.json` → 追加 `adapter_rolled_back`（seq 连续）。

### 4.4 `adapter-status` / `validate-adapter-registry`（上游，只读复用）

`cmd_validate_adapter_registry`（L613-616）→ `validate_adapter_registry`（L2220）读取 registry → 逐 record 检查（含四项 provenance 具名检查）→ 输出 JSON，exit 由 `valid` 决定。
`cmd_adapter_status`（L603-611）→ `registry_status`（L2339）先调 `validate_adapter_registry` 再 `_read_registry` 投影 status JSON（含 active 与 adapters[] 四字段），exit 由 `valid` 决定。

### 4.5 本仓探针（`scripts/test-ability-training-stories.mjs`）

入口 `node scripts/test-ability-training-stories.mjs --story <id> --scenario <id>` → `CHECKS[story.scenario]` → 依赖检查（`ABILITY_TRAINING_UPSTREAM_REPO` / `ABILITY_TRAINING_EXPORTS_DIR` / `ABILITY_TRAINING_PYTHON`）→ `withTmp` 创建 `os.tmpdir` 临时目录（结束 `rmSync` 清理）→ `runCli`（`spawnSync(python, ["scripts/bench_obs.py", ...args])`，cwd=上游仓）→ 断言 → `console.log("pass <story>.<scenario>: <detail>")` → exit 0；失败 `fail(...)` exit 1；依赖缺失 `DependencyGap` exit 2。探针只写临时目录，只读 v24 包/上游仓/obs-training-exports；fixture adapter 仅验证契约，不是可用模型权重。

## 5. 关键设计取舍

- **D1 不修改上游代码、不复刻校验逻辑**：provenance 契约已在只读上游基线 `93d3eb3`（origin/main）+ `48e6fca`（v30）实现并经 pytest 覆盖；本包把上游 CLI 当黑盒调用（`runCli`/`cliJson`/`expectCli`），JS 只做独立复算（`sha256Hex`/`canonicalJson`）与断言，避免第二实现漂移。备选是把 JS 侧校验规则再实现一遍作为对照，会引入与上游规则漂移的维护成本，不采用。
- **D2 探针改动纯追加，不动既有 helper/场景**：当前 main 的 `loopTrainer`（L269-302）与 `setupLoop`（L304-338）已经写合规 `adapter_manifest.json` 与 provenance config（loop-3 基线实跑 pass），因此本包无需改既有 loop fixture；新 helper 与 2 个 CHECKS 场景全部追加，`CHECKS` 条目追加在对象尾部，降低与并行包同文件改动的合并冲突。
- **D3 反例 fixture 用「单脚本 + mutation JSON 文件」参数化**：`writeProvenanceTrainer(tmp, name, mutation)` 写一个读取 `sys.argv[1]` 的 python trainer（模式：ok/missing/invalid_json/not_object/directory；`set`/`remove` 操作 manifest 字段）与对应 mutation JSON；命令串仅含路径（python 解释器 + 脚本 + 数据文件），避免在 `--trainer-command` 字符串里嵌 JSON/引号受 `shlex.split` 解析影响（尤其 macOS 路径含空格场景通过 `spawnSync` 参数传递整个命令串仍由上游 `shlex.split` 切分——路径中无空格）。`expectRunRejected` 为每个反例分配独立 `adapter`/`out` 目录并断言 `training_run.json` 不存在。
- **D4 反例覆盖口径（15 类形态 / 17 例运行）**：REQ-PROV-02 验收枚举 15 类形态：「缺必填任一」类拆为 `base_model`/`base_model_revision`/`adapter_format` 3 例运行，「`peft_config` 为字符串或数组」拆为字符串、数组 2 例运行 → 共 17 次 `run-training-job` 反例，全部断言 exit 1、stderr 含 `ADAPTER_MANIFEST_INVALID`、无 `training_run.json`；标准输出 detail 写明「15 类（17 例）」。
- **D5 篡改用独立副本、不改有效 registry 原地**：场景 2 先在临时 registry 完成 5 条审计链，再对每类篡改 `cpSync` 生成独立副本（A 记录/active 的 JSON 改写用 `JSON.stringify(..., null, 2)+"\n"`），逐例断言 `validate-adapter-registry` 与 `adapter-status` 均 exit 1、`valid=false`、`failed_checks` 数组逐项一致且包含对应具名检查；4 类 run provenance 破坏另用独立 `registry-gate-neg` 副本与只含 `training_run.json` 的 run 副本，逐例断言 `--out` gate 文件不存在、adapters 文件清单不变、`active.json` 字节不变、`audit.jsonl` 字节不变。
- **D6 场景 2 的 registry 基线沿用 `setupLoop`/`buildLoopReport`/`applyLoopGate` + loop 输入**：直接复用 `writeLoopInputs(tmp)`、`setupLoop(tmp,42)`（A）、`setupLoop(tmp,43)`（B）、`buildLoopReport`、`applyLoopGate` 得到与 loop-3 相同的 5 条审计链（fresh blocked → A registered → B low blocked → B good promoted → rollback A），再在其上断言 provenance 四字段/六字段与具名检查；不新造第二套 gate/report 夹具。
- **D7 蓝图最小 hunk（当前 v7 重做，不 cherry-pick 旧落地）**：上次 land 失败是旧基线（v4→v5 时代）的 `product-blueprints/ability-training.yaml` 冲突；本次以当前 main v7 为基线重新添加同名 `links`、`version: 8` 与 `history` v8 条目，只触碰该故事块与 version/history 顶部，不动其它故事/验收文案/status；证据 change 也按当前主线重新撰写。
- **D8 证据 change 采用既有 loop-evidence 形态**：`.openspec.yaml` + `acceptance.yaml` + `proposal.md`（frontmatter `lane: fix` + `stories` + `## Stories`）+ `specs/<change>/spec.md` + `tasks.md`；`acceptance.yaml` 的 `target` 不带环境变量前缀（与既有 `ability-training-loop-evidence/acceptance.yaml` 一致），运行环境由本机 `ABILITY_TRAINING_*` 注入，`expect: "pass"` 对应探针 stdout 以 `pass <story>.<scenario>` 开头且 exit 0。
- **D9 不修改故事 status、不手改 verified**：证据/蓝图登记完成后 `status` 仍 `draft`，由 Tide gate/verdict 按场景证据判定（nonGoal）。
- **D10 `adapter-status` 与 `validate-adapter-registry` 失败集一致的实现路径**：`registry_status` 内嵌调用 `validate_adapter_registry` 并原样返回其 `failed_checks`/`valid`，探针只按输出相等断言，不额外实现校验。
- **D11 不改上游 `registry_parse` 分支**：`validate_adapter_registry` 捕获 `_read_registry` 异常返回 `registry_parse`；`registry_status` 会再次 `_read_registry` 导致解析损坏时走 stderr 而非 JSON（§6 风险 6）。规格 REQ-PROV-05 的「相同 failed_checks」限定在 provenance/摘要篡改（合法 JSON registry），本包不改这一既有边界。

## 6. 兼容 / 迁移风险与结论

| # | 风险 | 影响面 | 结论 |
| --- | --- | --- | --- |
| 1 | 蓝图落地冲突（上次 land 失败根因） | `product-blueprints/ability-training.yaml` | **有结论**：上次尝试基于旧版蓝图（v4→v5 hunk）与当前 v7 冲突；本次按当前 v7 重新做最小 hunk（story `links` 3 行 + `version: 7→8` + `history` v8 顶部条目），不 cherry-pick 旧提交，冲突面收敛到本故事块与 history 顶部。 |
| 2 | 既有 loop / heldout-eval 探针回归 | `scripts/test-ability-training-stories.mjs` | **有结论**：当前 main 的 loop fixture 已产出合规 manifest/config；本包只追加 import 一项、helper 与 CHECKS 两条，不改既有条目。基线 `loop-3` 实跑 pass；verify 阶段复跑 loop-1/2/3 与 heldout-eval-1/2 作为回归证据。 |
| 3 | v29 之前登记的旧 adapter record（无 provenance 字段） | `validate-adapter-registry` / `adapter-status` | **有结论**：上游 v29 起旧记录会 fail-closed 报 `adapter_provenance_present:<id>`；规格 nonGoal 不迁移、不改写既有不可变 record；新登记走新配置/manifest/门禁链路。探针全部在临时 registry 从零登记，无旧记录依赖。 |
| 4 | v29 之前生成的旧 `training_job.json` / `training_run.json`（无 provenance/manifest） | `run-training-job` / `apply-eval-gate` | **有结论**：旧 job 无 `base_model_revision`/`adapter_format`，manifest 必填字段无法与 job config 一致 → `ADAPTER_MANIFEST_INVALID`；旧 run 无六键 provenance → `apply-eval-gate` 报 `ADAPTER_MANIFEST_INVALID`。fail-closed 符合规格，不提供兼容迁移路径（需按新契约重新 prepare/run）。 |
| 5 | 退出码/错误码兼容 | CLI 调用方 | **有结论**：`CONFIG_INVALID` 走既有 usage codes 映射（exit 2）；`ADAPTER_MANIFEST_INVALID`/`ADAPTER_MISSING` 不在 usage codes → exit 1；registry 校验 valid→0 / invalid→1。与既有 `_loop_exit_code` 一致，无新错误码。 |
| 6 | `adapter-status` 在 registry JSON 解析损坏时的输出形态 | `registry_status` | **有结论**：`registry_status` 在 `validate_adapter_registry` 之后再次 `_read_registry`，解析错误会以 stderr 错误（exit 1）退出而非 JSON；规格 REQ-PROV-05 的「validate 与 status 相同 failed_checks」只针对合法 JSON 的 provenance/摘要篡改（11 类篡改均为可解析 JSON）；不改上游边界，记录为已知残余边界。 |
| 7 | 并行包同改 `scripts/test-ability-training-stories.mjs` 的 CHECKS 冲突 | 探针脚本 | **有结论**：按 D2/D7 只在 `CHECKS` 末尾追加 2 条、helper 区追加新 helper、头部注释追加 1 行；不改既有条目与行；上次 CHECKS 冲突（`a4d1ce8075`）的教训已消化为最小追加。 |
| 8 | 上游 checkout 版本漂移（若 env 注入旧 checkout） | pytest / 探针 | **有结论**：规格 verification 固定 env 指向 `/Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229` @ `48e6fca`（含 v29 provenance 与 v30 adapter_consumption）；旧 checkout 会缺 v29 字段导致探针失败，属依赖基线而非代码缺陷（探针依赖缺失/断言失败会具名报出）。基线已在 §1 实测记录。 |
| 9 | fixture adapter 被误当真实模型权重 | 语义/展示 | **有结论**：nonGoal 明确不运行真实 GPU 训练、不验证权重可加载性；探针输出只陈述契约字段/摘要，不宣称真实模型效果。 |
| 10 | 数据库 / schema / 既有 API | 全仓 | **有结论**：零 DB 访问、零 schema 迁移、零 HTTP API 变更、零新依赖。 |

## 7. 验证策略（测试层级 / 关键用例 / 运行命令）

### 7.1 上游 pytest（只读基线，函数覆盖 provenance 与消费链）

已实测（§1）：`cd /Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 && /Users/chengsishi/finddata/law-bench-internal/.venv/bin/python -m pytest -q tests/test_bench_obs_runtime.py -k "training_rows_split_dedupe_comparability_and_validation or adapter_consumption or heldout_eval"` → `6 passed`（覆盖：v29 provenance 的 config/manifest/run/registry/validate 与篡改；held-out eval 3 个；v30 active adapter 消费解析 2 个）。

### 7.2 探针场景 1：`acc-ability-training-adapter-provenance-1`（REQ-PROV-01/02/03）

实现落在 `CHECKS["us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-1"]`，`withTmp` 内执行：

1. **8 类非法 config**（全部 `prepare-training-job` exit 2、stderr 含 `CONFIG_INVALID`、`--out` 目录不存在）：缺 `base_model_revision`；缺 `adapter_format`；`base_model_revision` 为空字符串；`adapter_format` 为纯空白 `"  "`；`base_model_revision` 为数字 `20261229`；`adapter_format` 为数组 `["peft-lora"]`；`tokenizer` 为空字符串；`tokenizer_revision` 为数字 `1`。
2. **合规 config 正例**：minimal（仅三必填 + seed 42）、显式 `tokenizer: null`/`tokenizer_revision: null`、全量（含 `tokenizer`/`tokenizer_revision`）执行 `prepare-training-job` exit 0，`training_job.json.config` 保留声明字段（显式 null 保留、缺省省略），`config_hash`/`job_id` 非空；仅把 `base_model_revision` 改为 `"rev-other"` 时 `config_hash` 与 `job_id` 均改变。使用全量 job 做后续 run。
3. **合规 manifest 的 run**（`run-training-job` + `--trainer-command` 调 `writeProvenanceTrainer("ok")`，exit 0 且写出 `training_run.json`）：
   - `adapter_manifest_digest` = `sha256(adapter_manifest.json 原始字节)`；`evidence.adapter_manifest_digest` 同值；
   - `adapter_provenance` 恰六键（`adapter_format,base_model,base_model_revision,peft_config,tokenizer,tokenizer_revision`），各值等于 manifest/config 对应值（`peft_config` 对象原样透传）；
   - `adapter.files["adapter_manifest.json"]` 的 `sha256` 等于 `adapter_manifest_digest`、`bytes` 等于 manifest 字节数；
   - 由 `adapter.files` 全量 `{name: sha256}` 映射经 `canonicalJson` + `sha256Hex` 复算的 digest 等于 `adapter.adapter_digest`，其前 16 位拼 `obs-adapter-` 等于 `adapter.adapter_id`；
   - 由 `{schema: "bench-observation-training-run.v1", job_id, adapter_digest}` 复算的 `obs-run-<sha[:16]>` 等于顶层 `run_id`。
4. **重跑复现**：同 job 同 manifest 重跑到另一 adapter/out 目录，`run_id`/`adapter_id`/`adapter_digest`/`adapter_manifest_digest`/`adapter_provenance` 完全一致。
5. **仅改 `peft_config`**：mutation set `peft_config: {peft_type:"LORA", r:16}` 重跑 exit 0，`adapter_manifest_digest`、`adapter_digest`、`adapter_id`、`run_id` 均改变，`adapter_provenance.peft_config.r === 16`。
6. **15 类 manifest 反例（17 例运行）**：由 `expectRunRejected` 逐例断言 exit 1、stderr 含 `ADAPTER_MANIFEST_INVALID`、`--out/training_run.json` 不存在：
   - 缺 manifest；非 JSON 文本；JSON 数组；manifest 为目录；`schema` 不符；
   - 缺 `base_model` / 缺 `base_model_revision` / 缺 `adapter_format`（3 例）；
   - `base_model` 不一致 / `base_model_revision` 不一致 / `adapter_format` 不一致；
   - `tokenizer` 不一致 / `tokenizer_revision` 不一致（job config 为全量声明）；
   - `tokenizer` 为空字符串；`tokenizer_revision` 为非字符串（如数字 `1`）；
   - `peft_config` 为字符串（`"qlora"`）/ `peft_config` 为数组（`[]`）（2 例）。
7. **prebuilt 正反例**：带合规 manifest（与全量 job config 一致、`peft_config: null`）的 prebuilt 目录 → 无 `--trainer-command` exit 0，`trainer.mode === "prebuilt"`、`adapter_provenance.peft_config === null`、manifest digest 一致；prebuilt 目录缺 manifest → exit 1、stderr `ADAPTER_MANIFEST_INVALID`、无 `training_run.json`；`--adapter-dir` 不存在 → exit 1、stderr `ADAPTER_MISSING`、无 `training_run.json`。
8. stdout：`pass us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-1: ...`，exit 0。

### 7.3 探针场景 2：`acc-ability-training-adapter-provenance-2`（REQ-PROV-04/05）

实现落在 `CHECKS["us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-2"]`，`withTmp` 内执行：

1. **共用夹具**：`writeLoopInputs(tmp)` + `setupLoop(tmp,42,"42")`（A）+ `setupLoop(tmp,43,"43")`（B）+ `buildLoopReport`（reportA good / reportBLow / reportBGood）+ `registry=tmp/registry`；`fourOf(run)` 提取 `{base_model,base_model_revision,adapter_format,adapter_manifest_digest}`。
2. **fresh gate-fail**（gateFail）：exit 1、`applied=false`、`active=null`、`adapters/` 与 `active.json` 不存在。
3. **A 登记**（gatePass）：exit 0；读 `adapters/<A>.json`：四字段与 A run 一致，且 `tokenizer`/`tokenizer_revision`/`peft_config` 等于 A run 的 `adapter_provenance` 对应值；`payload.active`/`active.json` 四字段=A；`audit_event.event === "adapter_registered"`、`seq === 2`。
4. **B 低分被 `max_drop` 阻止**（gateDrop）：exit 1、`applied=false`、`active.adapter_id === A`；`audit_event.event === "promotion_blocked"`、`seq === 3`；`rollback_basis` 与 `preserved_active` 四字段=A；`active.json` 仍 A。
5. **B 高分晋升**（gateDrop）：exit 0、`applied=true`、`active.adapter_id === B`、`previous_adapter_id === A`、四字段=B；`audit_event.event === "adapter_promoted"`、`seq === 4`、`rollback_basis` 四字段=A。
6. **rollback 回 A**：`rollback-adapter --registry REG --reason probe-provenance-rollback` exit 0；`active.adapter_id === A`、四字段=A；`audit_event.event === "adapter_rolled_back"`、`seq === 5`。
7. **`adapter-status`**：exit 0、`valid=true`、`failed_checks=[]`；`active` 四字段=A；2 条 `adapters[]` 各自含四字段（A=A、B=B）及其余状态字段；audit 事件序列 `promotion_blocked→adapter_registered→promotion_blocked→adapter_promoted→adapter_rolled_back` 且 `seq=[1,2,3,4,5]`。
8. **`validate-adapter-registry` 有效 registry**：exit 0；含 `valid`/`failed_checks`/`checks`/`active`/`adapter_count`/`audit_count`/`warnings`；`valid=true`、`failed_checks=[]`、`adapter_count=2`、`audit_count=5`；`checks` 中 A、B 各自 `adapter_provenance_present:<id>`、`adapter_manifest_digest_matches:<id>`、`adapter_files_digest_matches:<id>` 及 `active_provenance_matches` 均 `ok=true`。
9. **11 类 registry 篡改**（每类独立 `cpSync` 副本；`expectInvalidRegistry` 断言 `validate-adapter-registry` exit 1、`valid=false`、`failed_checks` 含指定检查，且 `adapter-status` exit 1、`valid=false`、`failed_checks` 与 validate 逐项相等）：
   - 删 A record 的 `base_model` / `base_model_revision` / `adapter_format` / `adapter_manifest_digest`（4 例）→ 含 `adapter_provenance_present:<A>`；
   - 改 `record.adapter_manifest_digest = "f"*64` → 含 `adapter_manifest_digest_matches:<A>`；
   - 改 `record.adapter_files["adapter_manifest.json"].sha256 = "0"*64` → 含 `adapter_manifest_digest_matches:<A>` **且** `adapter_files_digest_matches:<A>`；
   - 改 `record.adapter_files["weights.bin"].sha256 = "1"*64` → 含 `adapter_files_digest_matches:<A>` 且**不含** `adapter_manifest_digest_matches:<A>`；
   - 改 `active.json` 的 `base_model` / `base_model_revision` / `adapter_format` / `adapter_manifest_digest`（4 例）→ 含 `active_provenance_matches`。
10. **4 类 run provenance 破坏被 `apply-eval-gate` 拒绝**：对 registry 副本 `registry-gate-neg` 与只含 `training_run.json` 的 A run 副本（`makeRunCopy` 仅改顶层字段，`adapter.files`/`adapter_dir` 不变，确保 `_verify_run_adapter` 通过、命中 `_validate_run_provenance`）：删 `adapter_manifest_digest`、删 `adapter_provenance`、删六键之一（`adapter_provenance.adapter_format`）、改 `adapter_manifest_digest = "e"*64` 使其不等 `adapter.files["adapter_manifest.json"].sha256`。每例执行 `apply-eval-gate --registry ... --run ... --report reportA --gate gatePass --out out.json`：exit 1、stderr 含 `ADAPTER_MANIFEST_INVALID`、`--out` 不存在、`adapters` 文件清单不变、`active.json` 字节不变、`audit.jsonl` 字节不变。
11. stdout：`pass us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-2: ...`，exit 0。

### 7.4 回归与门禁复核命令

```bash
# 1) 规格对象机检（本次 design 复核，实测 present/valid/errors=[]）
node --input-type=module -e "import { validateObjectDocument } from './lib/development-doc-objects.js'; const r = validateObjectDocument({ worktree: process.cwd(), doc: { id: 'spec', format: 'object', path: 'docs/tide/sprints/run-ability-training-20261230-024458-1/pkt-001-spec', template: { id: 'doc-spec-driven-spec', version: '1.0.0', digest: 'sha256:753edb47fae25d3b2f055b2ecd56ceb361feaa2c79d9334fee09ca56e8fe3cbe' } } }); console.log(JSON.stringify(r));"

# 2) 上游 pytest（实测 6 passed）
cd /Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 && /Users/chengsishi/finddata/law-bench-internal/.venv/bin/python -m pytest -q tests/test_bench_obs_runtime.py -k "training_rows_split_dedupe_comparability_and_validation or adapter_consumption or heldout_eval"

# 3) 两条新探针（implement/verify 阶段跑）
ABILITY_TRAINING_UPSTREAM_REPO=/Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 \
ABILITY_TRAINING_EXPORTS_DIR=/Users/chengsishi/finddata/obs-training-exports \
ABILITY_TRAINING_PYTHON=/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python \
node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-provenance --scenario acc-ability-training-adapter-provenance-1
# 同上 --scenario acc-ability-training-adapter-provenance-2

# 4) 既有 loop 1/2/3 与 heldout-eval 1/2 回归（同 env 前缀；loop-3 基线已实测 pass）
# node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-1 (2/3 同法)
# node scripts/test-ability-training-stories.mjs --story us-ability-training-heldout-eval --scenario acc-ability-training-heldout-eval-1 (2 同法)

# 5) 双侧登记机检（implement 完成后）
node scripts/check-story-acceptance-decl.mjs ability-training-adapter-provenance-evidence
node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml

# 6) 语法与空白检查（implement 完成后）
node --check scripts/test-ability-training-stories.mjs
git diff --check
```

## 8. 规格覆盖核对矩阵

| 规格条目 | 设计章节 | 关键验证 |
| --- | --- | --- |
| REQ-PROV-01（config provenance 三必填/两可选、CONFIG_INVALID exit 2、不建 out 目录、config_hash/job_id 覆盖） | §1 §2.1 §3.1 §4.1 §5-D1 | 上游 pytest v29 段；探针场景 1 步骤 1-2 |
| REQ-PROV-02（manifest 契约与拒绝、ADAPTER_MANIFEST_INVALID exit 1 不写 run、ADAPTER_MISSING） | §2.1 §3.2 §4.2 §5-D3/D4 | 上游 pytest v29 段；探针场景 1 步骤 6-7 |
| REQ-PROV-03（run 顶层 digest/六键 provenance/evidence/files/digest 公式、重跑复现、peft_config 影响） | §2.1 §3.3 §4.2 | 上游 pytest v29 段；探针场景 1 步骤 3-5 |
| REQ-PROV-04（apply-eval-gate 前置校验与拒绝、record/active/preserved/rollback_basis 暴露、audit seq 不变） | §2.1 §3.4 §4.3 §5-D5/D6 | 上游 pytest v29 段；探针场景 2 步骤 2-6、10 |
| REQ-PROV-05（adapter-status 输出、validate 四类具名检查、缺失/篡改 fail 且两者 failed_checks 一致） | §2.1 §3.5 §4.4 §5-D10/D11 | 上游 pytest v29 段；探针场景 2 步骤 7-9 |
| REQ-PROV-06（探针两场景：8 config 反例、合规 run、重跑/peft 变更、15 类/17 例 manifest 反例、prebuilt 正反例；audit 5 条、11 类篡改、4 类 run 破坏；只写 tmp 清理、只读） | §2.2 §4.5 §5-D2/D3/D4/D5/D6 §7.2 §7.3 | 探针两命令 exit 0 且 stdout 以 `pass ...` 开头；既有 loop/heldout 探针无回归；上游 pytest 6 passed |
| REQ-PROV-07（evidence change 双侧登记、story status=draft、验收文案不变、两个机检 exit 0） | §2.2 §3.7 §5-D7/D8/D9 §7.4 | `check-story-acceptance-decl.mjs` 输出 `2 scenario declaration(s) valid`；`check-product-blueprint.mjs --strict` exit 0 |

## 9. 规格口径澄清（design 阶段，不改规格）

- REQ-PROV-06 的「15 类 manifest 反例」与 REQ-PROV-02 验收枚举的细分口径：设计按 **15 类形态 / 17 例运行** 落地（「缺必填任一」类拆 3 例：`base_model`/`base_model_revision`/`adapter_format`；「`peft_config` 为字符串或数组」拆 2 例：字符串/数组），完整覆盖 REQ-PROV-02 验收列出的全部形态，不裁剪任何一类；规格需求、接口与验证条目无需修改。
- 其余需求、接口契约与验证口径已覆盖设计所需全部裁定（配置/ manifest 字段规则、错误码与退出码、run/record/active/status 字段与摘要公式、具名检查名称），设计未发现规格缺口，不改 `pkt-001-spec`。