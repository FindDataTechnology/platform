# pkt-001 design · 设计映射：Active adapter 消费解析（us-ability-training-adapter-consumption）

- 阶段：spec-driven 第 2/5 阶段 · design（设计映射 / 契约设计）
- 规格真源：`docs/tide/sprints/run-ability-training-20261230-014123-1/pkt-001-spec/instance.json`（v0.2.0）
- 基线：paas-tide 工作树 `6c87c9d9b5`（specify 提交 `90a646c754`）；上游只读基线 `zhiyantai-internal-ability-obs-20261229` @ `93d3eb3`（branch `feat/ability-obs-training-20261229`，clean）；Python `/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python`（3.12.13）；v24 ready 包 `obs-training-exports/2026-12-29-ability-v24-ready-package`
- 阶段结论：设计逐条覆盖 `REQ-CONSUME-01..05` 与 6 个接口契约，不引入规格外能力；兼容/迁移风险全部有结论（§6）；无阻塞性未决项。

## 1. 现状基线（实测）

| 事实 | 值 / 位置 |
| --- | --- |
| 上游 CLI 入口 | `zhiyantai-internal-ability-obs-20261229/scripts/bench_obs.py`（argparse 子命令；adapter registry 已有 `apply-eval-gate`、`rollback-adapter`、`adapter-status`、`validate-adapter-registry`，**无** `resolve-active-adapter`，grep 确认） |
| CLI 错误输出/退出码风格 | `cmd_apply_eval_gate`/`cmd_rollback_adapter` 等捕获 `TrainingLoopError` 后 `print(f"{cmd}: {json.dumps(exc.as_dict(), ensure_ascii=False)}", file=sys.stderr)`；`_loop_exit_code`（L501-510）只把 `USAGE/CONFIG_INVALID/GATE_CONFIG_INVALID/EVAL_SET_INVALID/EVAL_RESULTS_INVALID/EVAL_REPORT_INVALID` 映射为 2，其余为 1；argparse 用法错误默认 exit 2 |
| 上游契约模块 | `src/bench/obs/training_loop.py`（2360 行）：schema 常量 L44-50（`ADAPTER_RECORD_SCHEMA="bench-observation-adapter.v1"`、`ADAPTER_REGISTRY_SCHEMA="bench-observation-adapter-registry.v1"`、`ADAPTER_MANIFEST_SCHEMA="bench-observation-adapter-manifest.v1"`、`TRAINING_RUN_SCHEMA="bench-observation-training-run.v1"`）、`ADAPTER_PROVENANCE_KEYS` 六字段 L51-58 |
| 哈希/序列化原语 | `_canonical_json`（L125）、`_sha256_bytes`（L133）、`_write_json`（L145-150：`json.dumps(ensure_ascii=False, indent=2, sort_keys=True)+"\n"`，UTF-8，自动建父目录）、`_read_json`（L153-162，缺文件/非法 JSON/非对象 → 传入 code）、`_normalize_path`（L190-191，`expanduser().resolve()`）、`_resolve_run_dir`（L199-201，文件取父目录） |
| adapter 目录摘要算法 | `_adapter_files(adapter_dir)`（L432-445）：`rglob("*")`，跳过非普通文件与符号链接，相对 POSIX 路径 → `{sha256, bytes}`，digest = sha256(`_canonical_json({name: entry["sha256"]})`)；空目录抛 `ADAPTER_EMPTY`，目录不存在抛 `ADAPTER_MISSING` |
| run 记录 | `run_training_job`（L592-716）写 `training_run.json`：`adapter_dir = str(adapter_path)`（L708，已经是 `_normalize_path` 后的规范化绝对路径）、`adapter = {adapter_id, adapter_digest, files}`、`adapter_manifest_digest`、`adapter_provenance` 六字段；`_load_training_run`（L583-589）支持传 run 目录或 `training_run.json` 本身 |
| run 校验 | `_verify_run_adapter(run)`（L567-580）：`if not adapter_dir: RUN_INVALID`；随后 `_adapter_files` 重算并对比 `adapter.adapter_digest` / `adapter.files`（不符 `ADAPTER_MUTATED`）。`_verify_run_adapter` 被 `build_eval_report`（L833-834）与 `apply_adapter_gate`（L1947-1948）共用 |
| registry 读取 | `_registry_paths`（L1875-1884）；`_read_registry`（L1887-1906）会读取**全部** `adapters/*.json` 并逐个校验 schema —— 解析命令不能直接复用（会把无关 adapter 的损坏误报成 `REGISTRY_INVALID`，且不校验 `active.adapter_id` 非空） |
| 登记/回滚现状 | `apply_adapter_gate`（L1936-2151）：门禁通过时构造 record（L2045-2072）但**不含 `adapter_dir`/`run_dir`**；已存在同名 record 且不等 → `ADAPTER_RECORD_CONFLICT`；写 record 前会先写 gate/report；blocked 分支不写 record/active。`rollback_adapter`（L2154-2214）只从目标 record 既有字段重建 `active.json` 并追加 `adapter_rolled_back` 审计（不改） |
| 既有校验/状态 | `validate_adapter_registry`（L2217-2333）、`registry_status`（L2336-2361）不校验也不输出 `adapter_dir`/`run_dir`；本故事不扩展（nonGoal） |
| 本仓探针 | `scripts/test-ability-training-stories.mjs`（1977 行）：`CHECKS` 表按 `<story>.<scenario>` 注册（L368 起）；已有 `writeLoopInputs`（L186：v24 包 3 split 共 9 行）、`setupLoop`（L304）、`buildLoopReport`（L340）、`applyLoopGate`（L346）、`runCli`/`expectCli`/`cliJson`/`withTmp`/`readJson`/`canonicalJson`/`sha256Hex`；`acc-ability-training-loop-3`（L1402-1485）已覆盖 registry 晋升/阻止/回滚/审计 5 事件 |
| 上游测试现状 | `tests/test_bench_obs_runtime.py` 的 loop/registry 断言位于一个需 `temp_db` 的大测试 `test_training_rows_split_dedupe_comparability_and_validation`（L4834 起）内；held-out eval 测试（L7720 起）是纯 `tmp_path` 测试，可复用其 `_heldout_eval_write_package` / `_heldout_eval_default_splits`（产出 `validate_training_package` valid 且 `readiness=ready` 的最小包，无需 DB） |

## 2. 模块与函数映射（规格 → 代码）

### 2.1 上游仓库 `zhiyantai-internal-ability-obs-20261229`

| 规格条目 | 模块 / 函数 / 常量 | 变更 |
| --- | --- | --- |
| REQ-CONSUME-01 / 03 / 04 | `src/bench/obs/training_loop.py` 新增：`ACTIVE_ADAPTER_SCHEMA = "bench-observation-active-adapter.v1"`；`resolve_active_adapter(registry_dir, out_path) -> dict[str, Any]`（公开入口：先 `_resolve_active_adapter_document(registry_dir)` 全量校验并组装文档，最后才 `_write_json(_normalize_path(out_path), document)`）；内部 `_resolve_active_adapter_document(registry_dir) -> dict[str, Any]`（§3.1 的 (a)-(g) 校验流水线 + 13 键输出文档，零写盘） | 新增 |
| REQ-CONSUME-01 序列化 | 复用 `_write_json`（落盘）与 `_canonical_json`/`_sha256_bytes`/`_adapter_files`（`verified_files_digest` 与既有 `adapter_digest` 同算法）；CLI stdout 用同一 `json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True) + "\n"`（不经 `_print`，因为 `_print` 不排序键）保证与文件逐字节一致 | 复用 |
| REQ-CONSUME-02 登记增量字段 | `src/bench/obs/training_loop.py` 修改 `apply_adapter_gate`：record 字典新增 `"adapter_dir": run.get("adapter_dir")`（严格等于 `training_run.json` 的 `adapter_dir`）与 `"run_dir": str(_resolve_run_dir(run_dir))`（`--run` 规范化绝对目录；传 `training_run.json` 文件时取父目录）；既有字段与 `ADAPTER_REGISTRY_POLICY`、active.json schema、审计结构均不动 | 修改（record 增量 2 键） |
| REQ-CONSUME-02 RUN_INVALID | `src/bench/obs/training_loop.py` 修改 `_verify_run_adapter`：`adapter_dir = run.get("adapter_dir")` 的校验由 `if not adapter_dir` 收紧为 `if not isinstance(adapter_dir, str) or not adapter_dir.strip(): raise TrainingLoopError("RUN_INVALID", "training run has no adapter_dir")`；调用点在 `apply_adapter_gate` 写任何 registry 文件之前 | 修改（边界收紧） |
| REQ-CONSUME-01/04 CLI 面 | `scripts/bench_obs.py`：新增 `cmd_resolve_active_adapter(args)`（成功：`sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True) + "\n")`，return 0；`TrainingLoopError`：`print(f"resolve-active-adapter: {json.dumps(exc.as_dict(), ensure_ascii=False)}", file=sys.stderr)`，return 1）；`build_parser()` 新增 `sub.add_parser("resolve-active-adapter", ...)`，`--registry`（required）、`--out`（required） | 新增 |
| REQ-CONSUME-05 | `tests/test_bench_obs_runtime.py` 末尾新增函数名含 `adapter_consumption` 的纯 `tmp_path` pytest 用例（§7.1，两次函数：成功/确定性/只读 + 反例/恢复，并覆盖 RUN_INVALID 与 CLI 面）；复用 `_heldout_eval_write_package`/`_heldout_eval_default_splits` 与 `obs_loop` 公开函数 | 新增 |

不新建独立模块（解析/登记/回滚同属 adapter registry 契约，见 D1）；不改 `rollback_adapter`、`validate_adapter_registry`、`registry_status`、`evaluate_adapter_gate`、`build_eval_report` 的主逻辑（仅 `_verify_run_adapter` 的一行条件收紧顺带作用于 `build_eval_report`）。

### 2.2 本仓 `paas-tide` 工作树

| 规格条目 | 模块 / 函数 | 变更 |
| --- | --- | --- |
| REQ-CONSUME-05 | `scripts/test-ability-training-stories.mjs`：头部故事清单补 `us-ability-training-adapter-consumption（acc-ability-training-adapter-consumption-1/2）`；`CHECKS` 表新增两个场景；新增小助手 `snapshotTree(dir)`（递归普通文件 `路径→sha256` 映射，忽略符号链接，用于只读指纹断言）与 `resolveOut(args, status)`（`runCli(["resolve-active-adapter", ...])` 包装）；复用 `withTmp`/`runCli`/`cliJson`/`expectCli`/`setupLoop`/`writeLoopInputs`/`buildLoopReport`/`applyLoopGate`/`readJson`/`canonicalJson`/`sha256Hex`/`realpathSync` | 新增 2 场景 |
| — | `docs/tide/sprints/run-ability-training-20261230-014123-1/pkt-001-design.md` | 新增（本文件） |

不改 `product-blueprints/ability-training.yaml`（蓝图故事保持 draft）；不改本仓其它运行时代码。

## 3. 数据契约（实现按此逐字对齐）

### 3.1 `resolve-active-adapter` 校验流水线（(a)→(g)，全部在写 `--out` 之前完成）

`_resolve_active_adapter_document(registry_dir)` 只做读操作（`exists/is_file/is_dir/read_text/read_bytes/rglob`），按下列顺序执行；任一失败 `raise TrainingLoopError(code, message, details)`，后续步骤不再执行（保证错误码优先级确定）：

| 步骤 | 校验 | 失败错误码 | `details` 建议 |
| --- | --- | --- | --- |
| (a1) | `root/active.json` 存在；否则 `NO_ACTIVE_ADAPTER` | `NO_ACTIVE_ADAPTER` | `{"path": ...}` |
| (a2) | `active.json` 为合法 JSON 对象（`_read_json(..., "REGISTRY_INVALID", "active adapter pointer")`）且 `schema == ADAPTER_REGISTRY_SCHEMA` 且 `adapter_id` 为非空字符串（`isinstance(str) and strip()`） | `REGISTRY_INVALID` | `{"field": ...}` |
| (b1) | `root/adapters/<active.adapter_id>.json` 为普通文件；否则 `ACTIVE_ADAPTER_MISSING` | `ACTIVE_ADAPTER_MISSING` | `{"adapter_id": ...}` |
| (b2) | record 为合法 JSON 对象（`_read_json(..., "REGISTRY_INVALID", "adapter record")`）且 `schema == ADAPTER_RECORD_SCHEMA` | `REGISTRY_INVALID` | `{"file": ...}` |
| (c1) | `record["adapter_dir"]`、`record["run_dir"]` 均为非空字符串（`isinstance(str) and strip()`）；否则 `ACTIVE_ADAPTER_MISSING` | `ACTIVE_ADAPTER_MISSING` | `{"field": "adapter_dir" / "run_dir"}` |
| (c2) | `Path(record["adapter_dir"]).is_dir()` 为真；`(Path(record["run_dir"]) / "training_run.json").is_file()` 为真；`record["adapter_files"]` 是 dict 且含键 `"adapter_manifest.json"`；`(adapter_dir / "adapter_manifest.json").is_file()` 为真 | `ACTIVE_ADAPTER_MISSING` | `{"missing": ...}` |
| (c3) | `record["adapter_files"]` 的每个键 `name`：`(adapter_dir / name).is_file()` 为真（缺失即报；**在步骤 (d) 之前跑完**，保证「缺文件」优先于「摘要漂移」） | `ACTIVE_ADAPTER_MISSING` | `{"missing_files": sorted(...)}` |
| (d1) | 重新枚举 adapter 目录：`files, files_digest = _adapter_files(adapter_dir)`（递归全部普通文件、跳过符号链接、`{相对 POSIX 路径: {sha256, bytes}}`、canonical digest 与既有 `adapter_digest` 同算法）。若该助手抛 `ADAPTER_MISSING`→归一为 `ACTIVE_ADAPTER_MISSING`、抛 `ADAPTER_EMPTY`→归一为 `ACTIVE_ADAPTER_MUTATED` | 依归一码 | — |
| (d2) | `unrecorded = sorted(set(files) - set(record["adapter_files"]))` 为空 | `ACTIVE_ADAPTER_MUTATED` | `{"unrecorded_files": unrecorded}` |
| (d3) | `files == record["adapter_files"]` 完全相等（覆盖：被记录文件被换成符号链接/消失后的残留键、任一文件 `sha256` 或 `bytes` 不符、record 条目类型损坏；`_adapter_files` 跳过符号链接 → 被记录文件变 symlink 时 `files` 缺该键 → 落到本步报 MUTATED） | `ACTIVE_ADAPTER_MUTATED` | `{"field": "adapter_files"}` |
| (d4) | `files_digest == record.get("adapter_digest")` | `ACTIVE_ADAPTER_MUTATED` | `{"expected": record.get("adapter_digest"), "actual": files_digest}` |
| (d5) | `manifest_raw = (adapter_dir / "adapter_manifest.json").read_bytes()`；`_sha256_bytes(manifest_raw) == record.get("adapter_manifest_digest")`（`manifest_raw` 复用给 (e)） | `ACTIVE_ADAPTER_MUTATED` | `{"field": "adapter_manifest_digest", ...}` |
| (e1) | `json.loads(manifest_raw.decode("utf-8"))` 成功、为 dict 且 `schema == ADAPTER_MANIFEST_SCHEMA` | `ACTIVE_ADAPTER_PROVENANCE_MISMATCH` | `{"file": "adapter_manifest.json"}` |
| (e2) | 对 `ADAPTER_PROVENANCE_KEYS` 全部 6 键：`manifest.get(key) == record.get(key)`（manifest 省略 nullable 字段等价 null，与创建时 `_validate_adapter_manifest` 的 `.get` 语义一致；`tokenizer`/`tokenizer_revision`/`peft_config` 允许为 `None` 并原样保留） | `ACTIVE_ADAPTER_PROVENANCE_MISMATCH` | `{"field": key}` |
| (f1) | 读 `Path(record["run_dir"]) / "training_run.json"` 文本，`json.loads` 成功、为 dict 且 `schema == TRAINING_RUN_SCHEMA`（非法 JSON/schema 不符归入 provenance 类，见 D5） | `ACTIVE_ADAPTER_PROVENANCE_MISMATCH` | `{"file": "training_run.json"}` |
| (f2) | run 与 record 绑定一致（逐项，任一不符即错）：`run["run_id"] == record["run_id"]`；`run["adapter"]["adapter_id"] == record["adapter_id"]`；`run["adapter"]["adapter_digest"] == record["adapter_digest"]`；`run["adapter"]["files"] == record["adapter_files"]`；`run["adapter_dir"] == record["adapter_dir"]`；`run["adapter_manifest_digest"] == record["adapter_manifest_digest"]`；`run["adapter_provenance"]` 为 dict、包含全部 `ADAPTER_PROVENANCE_KEYS` 键且每键 `== record.get(key)` | `ACTIVE_ADAPTER_PROVENANCE_MISMATCH` | `{"field": ...}` |
| (g) | active 与 record 绑定一致（逐项）：`adapter_id`、`adapter_digest`、`run_id`、`adapter_manifest_digest`、`base_model`、`base_model_revision`、`adapter_format`、`gate_id`、`eval_report_id`、`job_id` 直接等值；`active["package_id"] == record["package"]["package_id"]`、`active["dataset_id"] == record["package"]["dataset_id"]` | `ACTIVE_ADAPTER_PROVENANCE_MISMATCH` | `{"field": ...}` |

说明：

- 校验集合与规格 REQ-CONSUME-03 (a)-(g) 逐项对应，无额外校验项（不加规格未要求的 `validate_adapter_registry` 式全量审计；不读取其它 adapter record）。
- 错误码优先级由严格顺序保证：`NO_ACTIVE_ADAPTER` > `REGISTRY_INVALID`（active/record）> `ACTIVE_ADAPTER_MISSING`（步骤 c 全部）> `ACTIVE_ADAPTER_MUTATED`（步骤 d 全部）> `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`（步骤 e/f/g）。
- 每次调用都从磁盘重读 active/record/run/manifest/文件字节，无进程内缓存与持久缓存；`rollback-adapter` 写完 `active.json` 后下一次 `resolve-active-adapter` 立即读新指针。

### 3.2 `active_adapter.json`（`schema=bench-observation-active-adapter.v1`，顶层恰 13 键）

| 键 | 取值来源（全部经 §3.1 校验一致） | 约束 |
| --- | --- | --- |
| `schema` | 常量 `ACTIVE_ADAPTER_SCHEMA` | 固定 `bench-observation-active-adapter.v1` |
| `adapter_id` | `record["adapter_id"]` | == active.adapter_id == run.adapter.adapter_id |
| `adapter_digest` | `record["adapter_digest"]` | == files_digest == run.adapter.adapter_digest == active.adapter_digest |
| `run_id` | `record["run_id"]` | == run.run_id == active.run_id |
| `adapter_dir` | `record["adapter_dir"]` | 登记时由 `run_training_job` 写入的规范化绝对路径；== run.adapter_dir |
| `base_model` | `record["base_model"]` | == manifest/run.adapter_provenance/active 同值 |
| `base_model_revision` | `record["base_model_revision"]` | 同上 |
| `tokenizer` | `record.get("tokenizer")` | 可空，原样输出 `null` 或非空字符串；== manifest/run 同值 |
| `tokenizer_revision` | `record.get("tokenizer_revision")` | 同上 |
| `adapter_format` | `record["adapter_format"]` | == manifest/run/active 同值 |
| `peft_config` | `record.get("peft_config")` | 可空对象，原样输出 `null` 或 dict；== manifest/run 同值 |
| `adapter_manifest_digest` | `record["adapter_manifest_digest"]` | == sha256(`adapter_manifest.json` 原始字节) == run/active 同值 |
| `verified_files_digest` | `files_digest`（步骤 d1 重算） | 成功时必 == `adapter_digest` == sha256(`_canonical_json({相对路径: sha256})`) |

序列化契约（落盘与 stdout 共用）：

- 文本 = `json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True) + "\n"`，UTF-8 编码；即 `_write_json` 的既有格式（两空格缩进、键字典序、单个尾换行）。
- 成功路径：`resolve_active_adapter` 先完成全部校验并组装 document，再 `_write_json(_normalize_path(out_path), document)`（父目录不存在时创建）；CLI 通过 `sys.stdout.write(<同一文本>)` 输出 → 文件字节 == stdout 字节。
- 无时间戳、主机信息、文件级明细、权重内容、随机字段；同一 active 且磁盘不变时重复执行逐字节一致；A→B→A 后 A 的输出与初次 A 逐字节一致。

### 3.3 adapter record 增量字段（`apply-eval-gate`）与回滚联动

- `record["adapter_dir"]`：逐字复制 `training_run.json` 的 `adapter_dir`（`run_training_job` 写入时已是 `str(_normalize_path(adapter_dir))` 规范化绝对路径），保证验收等式 `record.adapter_dir == run.adapter_dir`。
- `record["run_dir"]`：`str(_resolve_run_dir(run_dir))`，即 `--run` 所指 run 目录的规范化绝对路径（`Path.expanduser().resolve()`；若 `--run` 传的是 `training_run.json` 文件则取父目录）。
- 既有 record 字段（`adapter_id`、`adapter_digest`、`run_id`、`job_id`、`package`、`config_hash`、`seed`、六项 provenance、`adapter_manifest_digest`、`eval_report_id`、`eval_report_digest`、`gate_id`、`gate_passed`、`adapter_files`、`policy`）保持原值；`ADAPTER_REGISTRY_POLICY` 不改；`active.json` schema 与字段不改（active 不含 `adapter_dir`/`run_dir`）。
- run 记录缺非空 `adapter_dir`（键缺失、`null`、非字符串、空白串）→ `_verify_run_adapter` 在 `apply_adapter_gate` 最前面抛 `RUN_INVALID`（早于 gate/report/record/active/audit 任何写盘）。
- 幂等：同一 run/report/gate 重复 `apply-eval-gate` → 新 record 与既有 record 完全相等（`run_dir` 规范化确定）→ `unchanged: true` 且不追加审计；若 registry 中已有**变更前**写下的旧 record（无 `adapter_dir`/`run_dir`），重复 apply 会产生 `existing_record != record` → `ADAPTER_RECORD_CONFLICT`（既有不可变语义，不静默改写；见 §6）。
- `rollback-adapter` 不改代码：默认回到 `previous_adapter_id` 或 `--to` 指定已登记 adapter，写 `active.json` 并追加 `adapter_rolled_back` 审计；目标 record 必须已含 `adapter_dir`/`run_dir` 才能被下一次解析（不含则 `ACTIVE_ADAPTER_MISSING`）。

### 3.4 错误码 / 退出码（`resolve-active-adapter`）

| 情形 | 错误码 | 退出码 | stderr / stdout |
| --- | --- | --- | --- |
| 校验全部通过并写出 `--out` | — | 0 | stdout = 与文件逐字节相同的 JSON 文档 |
| 缺 `--registry`/`--out` 或未知参数（argparse） | — | 2 | argparse usage 到 stderr |
| `active.json` 不存在 | `NO_ACTIVE_ADAPTER` | 1 | stderr `resolve-active-adapter: {"code":"NO_ACTIVE_ADAPTER","message":...}`；stdout 空 |
| active/record JSON 非法、非对象、schema 不符、active.adapter_id 空 | `REGISTRY_INVALID` | 1 | 同上格式，含 `details` 可选 |
| record 文件缺失、adapter_dir/run_dir 缺失或非非空字符串、adapter_dir 目录缺失、`training_run.json` 缺失、`adapter_manifest.json` 未记录或文件缺失、任一被记录文件缺失 | `ACTIVE_ADAPTER_MISSING` | 1 | 同上 |
| 未记录文件、文件 `sha256`/`bytes` 不符、重算 files digest 不符、manifest 原始字节 sha256 不符 | `ACTIVE_ADAPTER_MUTATED` | 1 | 同上 |
| manifest/training_run JSON 非法或 schema 不符、manifest/run 六项 provenance 与 record 不一致、run 绑定（run_id/adapter/adapter.files/adapter_dir/adapter_manifest_digest）与 record 不一致、active↔record 绑定 12 字段不一致 | `ACTIVE_ADAPTER_PROVENANCE_MISMATCH` | 1 | 同上 |

任何失败：不写出/不覆盖 `--out`（原不存在保持不存在且不创建父目录；原存在保持逐字节不变），stdout 不输出文档，不修改 registry（`active.json`/`audit.jsonl`/`adapters/`/`eval-reports/`/`gates/`）与 `adapter_dir` 任何文件，不追加审计，不改 active 指针，不复制/移动/硬链接任何 adapter 文件。

## 4. 调用链 / 数据流

### 4.1 `resolve-active-adapter --registry REG --out ACTIVE_JSON`

1. `argparse` 解析（必填 `--registry`、`--out`；缺参/未知参数 exit 2，不进入业务函数）。
2. `cmd_resolve_active_adapter` → `obs_loop.resolve_active_adapter(args.registry, args.out)`。
3. `_resolve_active_adapter_document(REG)`：按 §3.1 (a)→(g) 从磁盘重读并校验；组装 §3.2 文档于内存。
4. `_write_json(_normalize_path(out), document)`：仅此一次写盘（必要时建 `--out` 父目录；只写 `--out` 一个文件）。
5. 返回 document → CLI `sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True) + "\n")` → exit 0。
6. 任一步 `TrainingLoopError`：`cmd_resolve_active_adapter` 捕获 → stderr 一行 `resolve-active-adapter: {...}` → exit 1（步骤 4 未执行，故 `--out` 与 registry/adapter 目录零变化）。

只读保证（机制层）：函数链中不调用 `_append_audit`、不调用除步骤 4 外的 `_write_json`、不 `mkdir` registry/adapter 目录、不写锁/临时文件、不复制权重；唯一读路径是 `Path.exists/is_file/is_dir/read_text/read_bytes/rglob`。

### 4.2 `apply-eval-gate`（仅增量字段 + 收紧校验）

`cmd_apply_eval_gate` → `apply_adapter_gate(registry, run_dir, report, gate, ...)`：
1. `_load_training_run(run_dir)`。
2. `_verify_run_adapter(run)`：`adapter_dir` 非空字符串且非空白（否则 `RUN_INVALID`），`_adapter_files` 重算与 run 记录一致（否则 `ADAPTER_MUTATED`）。
3. `_validate_run_provenance(run)` → 读 report/gate → `_read_registry` → （可选 baseline）→ `evaluate_adapter_gate`。
4. blocked：写 gate/report/审计 `promotion_blocked`，不写 record/active（不变）。
5. passed：构 record（新增 `adapter_dir`、`run_dir` 两键）→ 写 record（已存在且不等 → `ADAPTER_RECORD_CONFLICT`）→ 写 `active.json`（不含新键，结构不变）→ 追加 `adapter_registered`/`adapter_promoted` 审计（结构不变）。

### 4.3 `rollback-adapter`（不改）

`cmd_rollback_adapter` → `rollback_adapter(registry, to_adapter_id=..., reason=...)` → 读 registry → 目标 record（缺失 `ROLLBACK_TARGET_MISSING`）→ 写 `active.json`（从目标 record 取既有字段）→ 追加 `adapter_rolled_back` 审计 → exit 0。下一次 `resolve-active-adapter` 读到新 `active.adapter_id`，沿指针读目标 record 的 `adapter_dir`/`run_dir` 校验并输出。

### 4.4 指纹不变式（验证口径）

对 registry 树（`active.json`、`audit.jsonl`、`adapters/**`、`eval-reports/**`、`gates/**`）与每个 adapter 目录分别计算 `{相对路径: sha256}` 映射。`resolve-active-adapter` 成功或失败前后，这两个映射必须逐项相等；在临时工作目录整树 diff 中，成功路径新增/变化的路径只能是 `--out`；失败路径新增/变化路径为空。

## 5. 关键设计取舍

- **D1 解析专用读取器，不复用 `_read_registry`**：`_read_registry` 会解析全部 `adapters/*.json`（无关 adapter 损坏会把解析误报成 `REGISTRY_INVALID`）且不校验 `active.adapter_id` 非空、不给 `NO_ACTIVE_ADAPTER`/`ACTIVE_ADAPTER_MISSING` 语义。备选是给 `_read_registry` 加只读单条模式（会牵动 validate/status/rollback 行为）。结论：`_resolve_active_adapter_document` 只用 `_read_json` 读 `active.json` 与 `<active.adapter_id>.json` 两个文件。
- **D2 摘要/序列化算法全部复用既有原语**：`verified_files_digest` 走 `_adapter_files`（与 `adapter_digest` 完全同源），manifest digest 用 `_sha256_bytes(manifest_raw)`，落盘用 `_write_json`；不新造第二套 canonical JSON 或哈希。保证 `verified_files_digest == adapter_digest == run.adapter.adapter_digest`。
- **D3 先全量校验、后单次写盘；stdout 与文件同字节**：校验与组装全部在内存完成，`_write_json` 只在最后一步执行，失败不建父目录不写盘；CLI 不用全局 `_print`（不排序键），改用与 `_write_json` 相同的 `dumps(..., indent=2, sort_keys=True) + "\n"`，使 stdout 字节 == 文件字节。
- **D4 record 增量字段取值**：`adapter_dir` 逐字复制 `run.adapter_dir`（`run_training_job` 已保证规范化绝对路径，从而满足验收等式 `record.adapter_dir == run.adapter_dir`）；`run_dir` 用既有 `_resolve_run_dir` 规范化（符号链接/相对路径/传文件路径都归一到同一 realpath 目录，重复 apply 幂等）。不改 `active.json` schema（active 不含目录字段，回滚仍只搬运既有字段）与 `ADAPTER_REGISTRY_POLICY`（避免无谓改动既有 record 语义）。
- **D5 错误归类按规格切分**：只有 `active.json` 与 active adapter record 的 JSON/schema 损坏归 `REGISTRY_INVALID`；`adapter_manifest.json` 与 `training_run.json` 的 JSON/schema 损坏以及三类记录间绑定不一致统一归 `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`（REQ-CONSUME-03 (e)(f) / REQ-04 已点名）。备选是把 manifest/run 损坏也归 `REGISTRY_INVALID`，不采用（与规格不符）。
- **D6 缺失优先于漂移的实现顺序**：步骤 (c) 遍历 `record.adapter_files` 全量做存在性检查，全部通过后才进入 (d) 枚举比对；删除任一文件（含 `adapter_manifest.json`）必报 `ACTIVE_ADAPTER_MISSING`，不会先撞摘要不符。符号链接沿用 `_adapter_files`「跳过符号链接」语义：被记录文件若被替换为符号链接，`files` 缺该键 → (d3) 报 `ACTIVE_ADAPTER_MUTATED`；新增符号链接被 rglob 跳过，不计入未记录文件（与既有 `adapter_digest` 语义一致）。
- **D7 每次调用现读磁盘、无缓存**：不引入任何状态文件/缓存/HTTP 面；A→B→A 即时生效只依赖 `active.json` 指针变化。`--out` 的位置由调用方负责（规格未定义对 out 落点的额外拒绝码），实现只写 `--out` 这一条路径；探针把 `--out` 放在独立目录并用整树 diff 证明无旁路写入。
- **D8 旧记录不迁移**：缺 `adapter_dir`/`run_dir` 的旧 record 由解析直接 `ACTIVE_ADAPTER_MISSING`（nonGoal）；`validate-adapter-registry`/`adapter-status` 不扩展（旧记录仍 valid）；旧 record 重复 `apply-eval-gate` 走既有 `ADAPTER_RECORD_CONFLICT`，不静默补写。

## 6. 兼容 / 迁移风险与结论

| # | 风险 | 影响面 | 结论 |
| --- | --- | --- | --- |
| 1 | 变更前登记的旧 registry（record 无 `adapter_dir`/`run_dir`）解析失败 | `resolve-active-adapter` → `ACTIVE_ADAPTER_MISSING`（details 指名字段） | **按规格 nonGoal 不迁移**；`validate-adapter-registry`/`adapter-status`/`rollback-adapter` 不读这两个字段，旧 registry 其余功能不受影响；旧记录需在新的登记链路重跑门禁（既有 `ADAPTER_RECORD_CONFLICT` 不静默改写）。风险有结论，非阻塞。 |
| 2 | `apply-eval-gate` record 字节变化（多 2 键） | 写盘 `adapters/<id>.json` 与 `apply-eval-gate` 返回的 `adapter` 块多 `adapter_dir`/`run_dir` 两键；`adapter_id`/`run_id`/`gate_id`/`eval_report_digest` 等 id 与摘要均不依赖 record 字典，保持不变 | additive 变更；现有 pytest 只断言字段子集、不比较整字典；loop-3 探针只查既有字段 → 无回归。 |
| 3 | `apply-eval-gate` 幂等性（同 run 重复 apply） | 两次 `run_dir` 都经 `_resolve_run_dir` 归一 → record 字节一致 → `unchanged:true`、不追加审计（原测试 `promoted1_again` 断言保持） | 通过。 |
| 4 | `_verify_run_adapter` 收紧 `adapter_dir` 非空校验 | 仅 `adapter_dir` 非字符串/空白串从原来的 `ADAPTER_MISSING` 改判 `RUN_INVALID`；正常 run（`run_training_job` 必写规范化绝对路径）无影响；`build_eval_report` 同受益 | 与 REQ-CONSUME-02 第三验收一致；无既有用例依赖该异常分支。 |
| 5 | 注册后目录移动/删除 | `adapter_dir` 或 `run_dir` 失效 → `ACTIVE_ADAPTER_MISSING`（fail-closed，不自动修复/回滚） | 预期语义；运行运维约束：登记后保持目录原地；处置方式是显式 `rollback-adapter` 到仍有效的已登记 adapter。 |
| 6 | `--out` 落点自伤（调用方把 `--out` 指进 registry/adapter 目录） | 解析只写 `--out` 一条路径；规格未定义额外拒绝码，不加规格外校验 | 残余风险记录：调用方/探针保证 `--out` 独立路径；实现不扩大错误码集合。 |
| 7 | 并发写同一 `--out` / 非原子写 | `_write_json` 为直接 `write_text`（与仓内其它 CLI 一致） | 规格只要求同一 active 串行重复字节一致；不加锁、不写临时文件（避免违反「只写 `--out` 一个文件」）。 |
| 8 | 数据库 / schema / 既有 API | 无 DB 访问、无 schema 迁移、无 HTTP 接口、无 `active.json` 字段变化 | 零迁移成本。 |

## 7. 验证策略（测试层级 / 关键用例 / 运行命令）

### 7.1 上游 pytest（`tests/test_bench_obs_runtime.py`，函数名含 `adapter_consumption`，纯 `tmp_path` 不依赖 DB）

复用与设计：
- 包夹具：`_heldout_eval_write_package(tmp_path / "pkg", _heldout_eval_default_splits())`（`validate_training_package` valid 且 `readiness=ready`，可被 `build_training_job` 接纳）。
- eval set / results / gate：由 `_heldout_eval_default_splits()` 全部 6 行生成裸 JSONL（`sample_key` 列表）与 results JSONL（每行 `metrics={"accuracy": 1.0}`），`obs_loop.build_eval_report(run_dir, eval_set_path, results_path, out)`；gate 配置 `{"metrics": {"accuracy": {"min": 0.5}}}`（A、B 均通过；不设 `max_drop`）。
- prebuilt adapter/run：为 seed 42/43 准备两个 adapter 目录，写入 `adapter.json`（含 seed 的 canonical 文本）、`weights.bin`（distinct bytes）、`adapter_manifest.json`（`schema=bench-observation-adapter-manifest.v1`，provenance 取自 job config，`peft_config` 可设 dict 或 None 覆盖 nullable 分支）；`build_training_job` → `run_training_job(job_dir, adapter_dir=..., out_dir=tmp_path/f"run-{seed}")` 得两个不同 `adapter_id`/`adapter_digest` 的 run。
- 指纹助手（测试内局部函数）：`_fingerprint(registry_dir, adapter_dirs)` 返回排序后的 `{path: sha256}` 映射（registry 全树 + adapter 目录），`_tree_files(root)` 返回 tmp 文件集合用于 diff。

**用例 1：`test_adapter_consumption_resolve_switch_determinism_and_readonly(tmp_path)`**

1. 登记 A：`apply_adapter_gate(registry, run_dir_a, report_a, gate_pass)` → 读 `adapters/<A>.json`：`record["adapter_dir"] == run_a["adapter_dir"]`（`str(run_a["adapter_dir"])`、规范化绝对路径）、`record["run_dir"] == str(run_dir_a.resolve())`；既有字段（package/config_hash/seed/eval_report_id/provenance/adapter_files/policy）保持；`validate_adapter_registry`/`registry_status` 仍 `valid=True`。
2. `resolve_active_adapter(registry, out_a)`：顶层键集合**恰为** 13 键（`schema`,`adapter_id`,`adapter_digest`,`run_id`,`adapter_dir`,`base_model`,`base_model_revision`,`tokenizer`,`tokenizer_revision`,`adapter_format`,`peft_config`,`adapter_manifest_digest`,`verified_files_digest`）；`schema=="bench-observation-active-adapter.v1"`；逐字段等于 record/run；`verified_files_digest == adapter_digest == obs_loop._adapter_files(Path(doc["adapter_dir"]))[1]`；`adapter_manifest_digest == sha256(manifest 原始字节)`；nullable 字段为 `None` 时原样 `null`。
3. 序列化：`out_a.read_bytes() == (json.dumps(doc, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")`，无时间戳/随机字段；重复 `resolve_active_adapter(registry, out_a2)` 与再次覆盖写 `out_a` → 字节逐字节相同；CLI `subprocess.run([sys.executable, "scripts/bench_obs.py", "resolve-active-adapter", "--registry", str(registry), "--out", str(out_cli)])` → exit 0、`stdout.encode() == out_cli.read_bytes()`、`out_cli` 与 `out_a` 相同。
4. 只读：resolve 前后 `_fingerprint(registry, [adapter_a_dir, adapter_b_dir])` 完全相同（`active.json`/`audit.jsonl`/`adapters`/`eval-reports`/`gates` 与 adapter 文件均不变）；整树文件集合 diff 仅新增对应 `--out` 路径（无权重复制）。
5. 切换：`apply_adapter_gate(registry, run_dir_b, report_b, gate_pass)` 晋升 B → resolve 得 `adapter_id == B`、输出字节 != A 的输出、`active.json.adapter_id == B`；`rollback_adapter(registry, reason="probe-rollback")` → `active.adapter_id == A`、审计末条 `adapter_rolled_back` → resolve 得 A 且输出与第一次 A 逐字节相同（A→B→A 即时生效，无配置/缓存）。
6. 边界：对不存在 `active.json` 的空 registry 调 `resolve_active_adapter` → `TrainingLoopError.code == "NO_ACTIVE_ADAPTER"`，CLI exit 1、stderr 含 `NO_ACTIVE_ADAPTER`、stdout 为空、`--out` 不存在且未创建父目录；`resolve-active-adapter --help` exit 0 且 usage 含 `resolve-active-adapter`、`--registry`、`--out`。
7. RUN_INVALID：复制 run A 的 `training_run.json` 到新目录并删除 `adapter_dir`（再试一次空白串 `"   "`）→ `apply_adapter_gate` 抛 `RUN_INVALID`；CLI exit 1 stderr 含 `RUN_INVALID`；registry `active.json`/`audit.jsonl` 字节与 adapters 文件清单不变。

**用例 2：`test_adapter_consumption_rejects_missing_mutated_provenance_and_recovers(tmp_path)`**

1. 建 registry：登记 A → 晋升 B → `rollback_adapter(registry, to_adapter_id=None)` 回到 A（active=A，previous=B；B 为有效已登记 adapter）。预置 `guard_out` 文件（固定字节）与不存在的 `fresh_out`（其父目录也不存在）。
2. 每个反例执行前先制造篡改并快照 `before = _fingerprint(registry, [adapter_a_dir])`；分别走 API（`pytest.raises(TrainingLoopError)` 断言 `.code`）与 CLI（exit 1、stderr 含对应 code、stdout 为空）；断言 `guard_out.read_bytes()` 不变、`fresh_out` 仍不存在且父目录未被创建、`after == before`、`active.json.adapter_id` 仍为 A；随后还原篡改（反例之间互不污染）：
   - 删除 `adapter_a_dir/weights.bin` → `ACTIVE_ADAPTER_MISSING`
   - 删除 `adapter_a_dir/adapter_manifest.json` → `ACTIVE_ADAPTER_MISSING`
   - 修改 `weights.bin` 内容（字节变化）→ `ACTIVE_ADAPTER_MUTATED`
   - 新增未记录文件 `adapter_a_dir/extra.bin` → `ACTIVE_ADAPTER_MUTATED`
   - 在 `adapter_manifest.json` 尾部追加空白字节（字节变、record 未变）→ `ACTIVE_ADAPTER_MUTATED`
   - 篡改 record 的 `base_model` → `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`
   - 篡改 record 的 `adapter_dir` 指向另一存在目录（与 `run.adapter_dir` 不一致）→ `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`
   - 篡改 `training_run.json` 的 `adapter_provenance.base_model` → `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`
   - 篡改 `active.json` 的 `base_model`（与 record 不一致）→ `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`
   - 复制一份 registry 并把 record 的 `adapter_dir`/`run_dir` 键删除（旧记录形态）→ `ACTIVE_ADAPTER_MISSING`
3. 恢复：保留对 A 的篡改（如改 `weights.bin` 内容，active 仍为 A，直接解析仍失败 `ACTIVE_ADAPTER_MUTATED`）→ CLI `rollback-adapter --registry REG --to B` exit 0 → `active.adapter_id == B` → `resolve_active_adapter(registry, recovered_out)` exit 0，文档 `adapter_id == B`，`verified_files_digest == B.adapter_digest`，`recovered_out` 写出；rollback 前 A 解析失败未改动 active 指针。

运行命令（与规格 verification 一致）：

```bash
cd /Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 && \
/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python -m pytest -q tests/test_bench_obs_runtime.py \
  -k "adapter_consumption or heldout_eval"
/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python scripts/bench_obs.py resolve-active-adapter --help
```

### 7.2 本仓探针（`scripts/test-ability-training-stories.mjs`，只读 v24 包 + 上游 CLI，写 `os.tmpdir`）

- `acc-ability-training-adapter-consumption-1`：`withTmp` → `writeLoopInputs(tmp)` + `setupLoop(tmp,42,"42")`（A）+ `setupLoop(tmp,43,"43")`（B）→ `buildLoopReport` 得 A/B 的 good 报告；registry 在 `tmp/registry`；`applyLoopGate` 登记 A（0）；读 `adapters/<A>.json` 断言 `adapter_dir === a.run.adapter_dir`、`run_dir === realpathSync(a.runDir)`（macOS `/var`→`/private/var` 用 `realpathSync` 与 Python `resolve()` 对齐）；CLI `resolve-active-adapter --registry REG --out tmp/out/a.json` exit 0：`readJson` 断言顶层键恰 13 键、schema、字段与 A record/run 一致、`verified_files_digest === adapter_digest`、与 JS 重算的 `{相对路径: sha256}` canonical digest 相同；`readFileSync` 断言文件为 `JSON.stringify` 等价格式（UTF-8、两空格缩进、键排序、尾换行，用 `canonicalJson` + `sha256Hex` 或直接比较 `JSON.stringify(doc, null, 2)` 前需排序确认——直接对 `JSON.stringify(JSON.parse(text), null, 2) + "\n"` 比对字节）；重复解析到 `tmp/out/a2.json` 与覆盖写 `tmp/out/a.json` → sha256 相同；快照 `snapshotTree(registry)` + 两个 adapter 目录 + tmp 整树前后 diff：registry/adapter 指纹不变、新增仅 `out/*.json`；`applyLoopGate` 晋升 B（`gateDrop`，依赖 active 存储报告做 baseline）→ 解析得 B（adapter_id B、输出 sha256 ≠ A）→ `cliJson(["rollback-adapter", "--registry", registry, "--reason", "probe-rollback"], 0)` → 解析得 A 且 sha256 === 首次 A；空 registry 解析 exit 1 且 stderr 含 `NO_ACTIVE_ADAPTER`、`--out` 不存在。
- `acc-ability-training-adapter-consumption-2`：A、B 登记后先晋升 B 再 rollback 回 A（active=A、previous=B）；预置 `guard.json`（固定字节）与不存在 `fresh/out.json`；逐项反例（每项先篡改、再快照 `snapshotTree(registry)` 与 A adapter 目录指纹、执行 `resolve-active-adapter`（带 `--out guard.json` 与 `--out fresh/out.json` 各一次）→ exit 1 且 stderr 含指定 code、stdout 不含 `bench-observation-active-adapter.v1`、guard 字节不变、fresh 不存在且父目录未创建、指纹前后一致、`active.json.adapter_id` 仍 A、随后还原）：删 `weights.bin`/删 `adapter_manifest.json` → `ACTIVE_ADAPTER_MISSING`；改 `weights.bin` 字节/新增 `extra.bin`/在 manifest 后追加空白 → `ACTIVE_ADAPTER_MUTATED`；改 A record `base_model`/改 A record `adapter_dir`/改 A run `adapter_provenance.base_model`/改 active `base_model` → `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`；保留 A 篡改（如改权重）→ CLI `rollback-adapter --registry REG --to B` exit 0 → active=B → 解析 exit 0 且 `adapter_id === B`、`verified_files_digest === B.adapter_digest` 写出 `out/recovered.json`。

运行命令：

```bash
ABILITY_TRAINING_UPSTREAM_REPO=/Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 \
ABILITY_TRAINING_EXPORTS_DIR=/Users/chengsishi/finddata/obs-training-exports \
ABILITY_TRAINING_PYTHON=/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python \
node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-consumption \
  --scenario acc-ability-training-adapter-consumption-1
# 同上 --scenario acc-ability-training-adapter-consumption-2
```

### 7.3 回归与门禁复核

```bash
# 既有 loop-3 探针不回归（record 仅增字段、adapter-status/audit 5 事件不变）
ABILITY_TRAINING_UPSTREAM_REPO=/Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 \
ABILITY_TRAINING_EXPORTS_DIR=/Users/chengsishi/finddata/obs-training-exports \
ABILITY_TRAINING_PYTHON=/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python \
node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-3
# 相邻 heldout-eval 两条探针不回归（见 pkt-003 design §7.2；同一 env 前缀）
# 规格对象校验（不改规格，仅复核）
node --input-type=module -e "import { validateObjectDocument } from './lib/development-doc-objects.js'; const r = validateObjectDocument({ worktree: process.cwd(), doc: { id: 'spec', format: 'object', path: 'docs/tide/sprints/run-ability-training-20261230-014123-1/pkt-001-spec', template: { id: 'doc-spec-driven-spec', version: '1.0.0', digest: 'sha256:753edb47fae25d3b2f055b2ecd56ceb361feaa2c79d9334fee09ca56e8fe3cbe' } } }); console.log(JSON.stringify(r));"
# 蓝图 strict（不改蓝图，仅复核）
node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml
```

探针只写 `os.tmpdir`，只读 v24 包与上游 CLI，不改导出根目录/上游仓；fixture adapter 仅用于契约验证，不宣称为真实模型权重。

## 8. 规格覆盖核对矩阵

| 规格条目 | 设计章节 | 关键验证 |
| --- | --- | --- |
| REQ-CONSUME-01（解析命令/13 键输出/确定性/即时切换/只读不复制） | §2.1 §3.2 §4.1 §5-D2/D3/D7 | pytest 用例 1；探针场景 1 |
| REQ-CONSUME-02（record 增量 adapter_dir/run_dir、RUN_INVALID、回滚联动） | §2.1 §3.3 §4.2 §4.3 §5-D4 | pytest 用例 1（步骤 1/5/7）；探针场景 1/2 |
| REQ-CONSUME-03（重校验 (a)-(g)、错误码优先级、缺文件优先漂移） | §3.1 §5-D1/D5/D6 | pytest 用例 2；探针场景 2 |
| REQ-CONSUME-04（fail-closed、退出码、不写/不覆盖 out、不改 registry/adapter、恢复路径） | §3.4 §4.1 §4.4 §6 | pytest 用例 2；探针场景 2 |
| REQ-CONSUME-05（可复跑探针两场景 + 上游 `-k adapter_consumption` + 既有探针不回归） | §2.2 §7.1 §7.2 §7.3 | 上述全部命令 |

## 9. 规格勘误记录（design 阶段）

- 无。`pkt-001-spec` v0.2.0 的需求、接口契约与验证口径已覆盖设计所需全部裁定（record 增量字段、`verified_files_digest` 同算法、13 键输出、错误码归类与优先级、缺文件优先、旧记录不迁移），设计未发现规格缺口，不改规格。