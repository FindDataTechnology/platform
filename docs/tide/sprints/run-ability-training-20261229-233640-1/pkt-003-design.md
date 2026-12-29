# pkt-003 design · 设计映射：冻结 held-out 评估集（us-ability-training-heldout-eval）

- 阶段：spec-driven 第 2/5 阶段 · design（设计映射 / 契约设计）
- 规格真源：`docs/tide/sprints/run-ability-training-20261229-233640-1/pkt-003-spec/instance.json`（v0.3.0）
- 基线：paas-tide 工作树 `eecee08d9227`（specify 提交 `a1ddf5819a2b`）；上游只读基线 `zhiyantai-internal-ability-obs-20261229` @ `1448119aaec`（branch `feat/ability-obs-training-20261229`，clean）
- 阶段结论：设计逐条覆盖 `REQ-HELDOUT-01..05` 与 6 个接口契约，不引入规格外能力；兼容/迁移风险全部有结论（§6）；无阻塞性未决项。

## 1. 现状基线（实测）

| 事实 | 值 / 位置 |
| --- | --- |
| 上游 CLI 入口 | `zhiyantai-internal-ability-obs-20261229/scripts/bench_obs.py`（argparse 子命令；已有 `validate-package`、`build-eval-report`、`apply-eval-gate` 等） |
| 上游训练/评估契约模块 | `src/bench/obs/training_loop.py`：`TrainingLoopError`、`_canonical_json`、`_sha256_file`、`_write_json`、`load_eval_set`、`build_eval_report`、`admit_training_package` |
| 包校验模块 | `src/bench/obs/export.py`：`validate_training_package(package_dir)` 返回 `{schema, valid, package_dir, package_id, checks, failed_checks, warnings}` |
| v24 ready 包 | `obs-training-exports/2026-12-29-ability-v24-ready-package`：`package_id=obs-pkg-2da2df50bb509089`、`source.dataset_id=obs-train-e2b7a74f7a2c24f2`、`package_manifest.json` 原始字节 sha256 `11684a1848359255b93382fdb2d43ccb065d7fbd0f22531c77be53c01cf0908a`，`readiness={status:ready, ready:true, failed_blockers:[]}`；splits 行数 train=5 / validation=1 / test=3 |
| v24 split sample_key | test：`29160de4-…`(commercial-analysis-research@1.0.0)、`3392484a-…`(local-ops-smoke@1.0.1)、`9afedee9-…`(local-ops-smoke@1.0.0)；validation：`180d536b-84e0-43bd-98ec-b4eb99f6ad99`；train：`d3336527-…`、`86b03f50-…`、`5abdc0ba-…`、`e7a4c604-…`、`8e562f2e-…` |
| 上游尚未实现 | 仓库内无 `export-eval-set` / `validate-eval-set` / `eval_set_manifest` / `EVAL_SET_LEAKAGE` 任何符号（grep 确认） |
| 本仓探针 | `scripts/test-ability-training-stories.mjs`（`CHECKS` 表按 `<story>.<scenario>` 注册；已有 `us-ability-training-loop` 的 `writeLoopInputs`/`setupLoop`/`buildLoopReport` 助手与 `runCli`/`cliJson`/`withTmp`） |
| 兼容基线 | 旧 `build-eval-report --eval-set FILE` 裸 JSONL：`report_id` 公式 = `obs-eval-` + sha256(canonical_json({schema, run_id, job_id, package_id, dataset_id, package_manifest_sha256, config_hash, seed, adapter_id, adapter_digest, eval_set_digest, metrics, by_ability}))[:16]`；`acc-ability-training-loop-2` 固定 9 行报告 `report_id=obs-eval-f56343a6f9b94da0` |

## 2. 模块与函数映射（规格 → 代码）

### 2.1 上游仓库 `zhiyantai-internal-ability-obs-20261229`

| 规格条目 | 模块 / 函数 / 常量 | 变更 |
| --- | --- | --- |
| REQ-HELDOUT-01 / 02 | `src/bench/obs/training_loop.py` 新增：`EVAL_SET_MANIFEST_SCHEMA="bench-observation-eval-set-manifest.v1"`、`EVAL_SET_EXPORT_SCHEMA="bench-observation-eval-set-export.v1"`、`EVAL_SET_VALIDATION_SCHEMA="bench-observation-eval-set-validation.v1"`、`EVAL_SET_MANIFEST_FILE="eval_set_manifest.json"`、`EVAL_SET_FILE="eval_set.jsonl"`、`EVAL_SET_POLICY`（固定字面量）、`export_eval_set(package_dir, out_dir) -> dict`、内部助手 `_read_package_manifest_ready(package_dir)`、`_eval_row_from_test_row(row)`、`_eval_set_manifest_document(...)` | 新增 |
| REQ-HELDOUT-03 | `src/bench/obs/training_loop.py` 新增：`validate_eval_set(package_dir, eval_set_dir) -> dict`、内部共享检查器 `_inspect_frozen_eval_set(eval_set_dir) -> dict`（返回 19 项 checks + 解析产物，不抛异常） | 新增 |
| REQ-HELDOUT-04 | `src/bench/obs/training_loop.py` 修改：`build_eval_report(run_dir, eval_set_path, results_path, out_path=None)` 在 `eval_set_path` 为目录时走冻结目录分支（复用 `_inspect_frozen_eval_set` + run.package 绑定校验），文件路径分支保持原代码路径不变 | 修改（仅分流） |
| REQ-HELDOUT-01/03/04 CLI 面 | `scripts/bench_obs.py`：新增 `cmd_export_eval_set(args)`、`cmd_validate_eval_set(args)` 与两个 `sub.add_parser("export-eval-set" / "validate-eval-set")`（`--package`、`--out` / `--package`、`--eval-set`）；`build-eval-report` 的 `--eval-set` help 改为「JSONL file or frozen eval-set directory」 | 新增 / 文案 |
| REQ-HELDOUT-05 | `tests/test_bench_obs_runtime.py` 新增函数名含 `heldout_eval` 的 pytest 用例（见 §7.1） | 新增 |

不新建独立模块（见 D1）；不改 `export.py` 的 `validate_training_package`、`package_id` 算法、splits 划分。

### 2.2 本仓 `paas-tide` 工作树

| 规格条目 | 模块 / 函数 | 变更 |
| --- | --- | --- |
| REQ-HELDOUT-05 | `scripts/test-ability-training-stories.mjs`：`CHECKS` 表新增 `us-ability-training-heldout-eval.acc-ability-training-heldout-eval-1` 与 `…-2`；文件头故事清单补一行；复用 `withTmp`/`runCli`/`cliJson`/`expectCli`/`setupLoop`/`writeLoopInputs`/`buildLoopReport`/`readJson`/`readJsonl`/`canonicalJson`；新增 `sha256File`（`node:crypto`）等小助手 | 新增 2 场景 |
| 规格文档 | `docs/tide/sprints/run-ability-training-20261229-233640-1/pkt-003-spec/instance.json` v0.3.0：仅修正泄漏样例归属（180d536b 属 validation，补 train 样例 d3336527） | 勘误 |
| 本设计文档 | `docs/tide/sprints/run-ability-training-20261229-233640-1/pkt-003-design.md` | 新增 |

## 3. 数据契约（实现按此逐字对齐）

### 3.1 `eval_set.jsonl`

- 来源：仅 `package_dir/splits/test.jsonl` 的行（不读 `sft/`、`agentic/`）。
- 行投影：恰 3 键 `{"sample_key", "ability_id", "ability_version"}`，分别取 `row["sample_key"]`、`row["ability"]["ability_id"]`、`row["ability"]["version"]`；三者都必须是非空字符串（`isinstance(str)` 且 `strip()` 非空），否则 `EVAL_SET_INVALID`；`sample_key` 重复同样 `EVAL_SET_INVALID`。
- 排序：按 `sample_key` 升序（Python 字符串字典序）。
- 序列化：每行 `json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n"`，UTF-8 写盘；不含 `messages/response/prompt/…` 或任何额外字段。
- v24 实测参考：346 bytes，sha256 `8cb38d0d3f15e8b8bfb13f1d608479c45f68a15ef604f86b537329a3cd84df8b`，规范 digest `6a4254d0f2f033d09e2bebca7af85b29eb7ba274232f32aacd20492412122a15`（3 行，顺序 29160de4→3392484a→9afedee9）。

### 3.2 `eval_set_manifest.json`

- schema：`bench-observation-eval-set-manifest.v1`
- 顶层字段（`sort_keys=True` 序列化，故键序确定）：`schema`、`package_id`、`dataset_id`、`package_manifest_sha256`（`package_manifest.json` 原始字节 sha256）、`split`（固定 `"test"`）、`row_count`、`ability_keys`（升序去重 `ability_id@ability_version`）、`samples_by_ability`（按 ability_key 升序的计数映射）、`eval_set{file:"eval_set.jsonl", rows, bytes, sha256, digest}`、`policy`（固定字面量字典：来源 test split、确定性排序/canonical JSON、不含训练正文、无时间戳/绝对路径、泄漏由 validate-eval-set 拒绝）。
- `eval_set: {file, rows, bytes, sha256, digest}`：`bytes`/`sha256` 为 `eval_set.jsonl` 原始字节长度与 sha256；`rows` 等于 `row_count`；`digest` 用既有 `load_eval_set` 同算法：对每行注入 `ability_key`（`_ability_key(row)`）后 `canonical_json + "\n"` 拼接取 sha256。
- 计算方式：`export_eval_set` 先写出 `eval_set.jsonl` 字节，再用 `load_eval_set(eval_set_path)` 取 `meta.digest / meta.rows / meta.abilities / meta.samples_by_ability`（保证与旧 report 的 `eval_set_digest` 完全同源），不另写第二套 digest 算法。
- 序列化：`json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n"`，UTF-8。manifest 文本不得含 `out_dir`、绝对路径、`generated_at/created_at` 等时间戳。
- v24 参考字段：`row_count=3`、`ability_keys=["commercial-analysis-research@1.0.0","local-ops-smoke@1.0.0","local-ops-smoke@1.0.1"]`、`samples_by_ability` 每项 `1`、`eval_set={file:"eval_set.jsonl", rows:3, bytes:346, sha256:"8cb38d0d…", digest:"6a4254d0…"}`。

### 3.3 `validate-eval-set` 输出 JSON（`bench-observation-eval-set-validation.v1`）

字段：`schema`、`valid`、`package_dir`、`eval_set_dir`、`package_id`、`dataset_id`、`package_manifest_sha256`、`eval_set_manifest_sha256`、`split`、`row_count`、`ability_keys`、`checks[{name, ok, detail?}]`、`failed_checks`（= `[c.name for c in checks if not c.ok]`）、`errors[{code, message, sample_keys?}]`。

`checks` 固定 19 项（顺序固定；前 18 项为规格点名的至少集，第 14 项为显式补充）：

| # | check name | 判定 | 失败错误码 |
| --- | --- | --- | --- |
| 1 | `package_valid` | `obs_export.validate_training_package(package_dir)["valid"] is True`（**只要求 valid，不要求 readiness=ready**） | `PACKAGE_INVALID` |
| 2 | `eval_set_manifest_exists` | `<eval_set_dir>/eval_set_manifest.json` 存在 | `EVAL_SET_INVALID` |
| 3 | `eval_set_manifest_json_parse` | 可解析为 JSON object | `EVAL_SET_INVALID` |
| 4 | `eval_set_manifest_schema` | `schema == "bench-observation-eval-set-manifest.v1"` | `EVAL_SET_INVALID` |
| 5 | `eval_set_file_exists` | `<eval_set_dir>/eval_set.jsonl` 存在 | `EVAL_SET_INVALID` |
| 6 | `eval_set_file_sha256` | 文件原始字节 sha256 == `manifest.eval_set.sha256` | `EVAL_SET_INVALID` |
| 7 | `eval_set_file_bytes` | 文件字节数 == `manifest.eval_set.bytes` | `EVAL_SET_INVALID` |
| 8 | `eval_set_jsonl_parse` | 每个非空行解析为 JSON object（跳过空白行，同 `_read_jsonl`） | `EVAL_SET_INVALID` |
| 9 | `eval_rows_schema` | 每行键集合**恰为** `{sample_key, ability_id, ability_version}` 且三值均为非空字符串 | `EVAL_SET_INVALID` |
| 10 | `eval_rows_unique_sample_keys` | 无重复 `sample_key` | `EVAL_SET_INVALID` |
| 11 | `eval_set_digest_matches_manifest` | 用 `load_eval_set(eval_set.jsonl)` 重算 `meta.digest == manifest.eval_set.digest` | `EVAL_SET_INVALID` |
| 12 | `manifest_row_count_matches` | `manifest.row_count == manifest.eval_set.rows == len(rows)` | `EVAL_SET_INVALID` |
| 13 | `manifest_ability_keys_match` | 重算升序去重 ability_keys == `manifest.ability_keys` | `EVAL_SET_INVALID` |
| 14 | `manifest_samples_by_ability_match` | 重算 `samples_by_ability` == `manifest.samples_by_ability` | `EVAL_SET_INVALID` |
| 15 | `manifest_binds_package` | `manifest.package_id == package_id` 且 `manifest.dataset_id == dataset_id` 且 `manifest.package_manifest_sha256 == sha256(package_manifest.json 原始字节)` | `EVAL_SET_INVALID` |
| 16 | `manifest_split_is_test` | `manifest.split == "test"` | `EVAL_SET_INVALID` |
| 17 | `no_train_validation_leakage` | `set(eval sample_key) ∩ (train_keys ∪ validation_keys) == ∅` | `EVAL_SET_LEAKAGE`（`sample_keys`=升序泄漏键） |
| 18 | `eval_rows_known_in_package_test_split` | 每个 eval 行 `sample_key ∈ test split` 且 `ability_id/ability_version` 等于该 test 行的 `ability.ability_id/ability.version` | `EVAL_SET_INVALID`（`sample_keys`=未知/不符键） |
| 19 | `eval_rows_cover_test_split` | `set(test split keys) ⊆ set(eval sample_keys)`（不缺失 test 行） | `EVAL_SET_INVALID`（`sample_keys`=缺失键） |

错误聚合规则（保证「即使同时存在 digest 不一致也保留泄漏码」）：

- 不做 fail-fast：所有检查都跑完（依赖缺失时该 check 记 `ok=false`，`detail` 注明原因），`valid = (len(failed_checks) == 0)`。
- `errors` 按固定次序聚合，每个 code 至多一条：`PACKAGE_INVALID` → `EVAL_SET_LEAKAGE` → `EVAL_SET_INVALID`。
- 只要 check 17 失败 MUST 产出 `EVAL_SET_LEAKAGE` 条目（`sample_keys` 为升序泄漏键）；只要除 check 1/17 之外的任一 check 失败 MUST 产出 `EVAL_SET_INVALID` 条目（`sample_keys` 为涉及样本键的升序并集，纯 schema/digest 类失败可省略该字段）；check 1 失败产出 `PACKAGE_INVALID`。
- 包校验失败（check 1 false）时：仍执行与包无关的自洽检查 2-14、16；依赖包数据的 check 15、17、18、19 记 `ok=false, detail="package_invalid"`；`errors` 含 `PACKAGE_INVALID`（以及任何独立自洽检查失败导致的 `EVAL_SET_INVALID`），`failed_checks` 含 `package_valid`。

### 3.4 `build-eval-report` 两种模式（`bench-observation-eval-report.v1`）

分流：`_normalize_path(eval_set_path).is_dir()` → 冻结目录模式；否则旧裸 JSONL 模式（原代码路径）。

| 报告字段 | 裸 JSONL（旧，保持不变） | 冻结目录（新） |
| --- | --- | --- |
| 顶层 `eval_set_digest` | `load_eval_set` digest | `manifest.eval_set.digest`（且与重算一致） |
| 顶层 `eval_set_manifest_sha256` | 不存在 | `eval_set_manifest.json` 原始字节 sha256 |
| `eval_set` 块 | `{digest, rows, abilities}` | `{digest, rows, abilities, manifest_sha256, package_id, dataset_id, package_manifest_sha256, split}` |
| `report_id` 哈希 core | 原 13 字段（不含新字段） | 原 core + `eval_set_manifest_sha256` |
| 聚合字段/语义（`sample_count`、`result_count`、`missing_sample_count/keys`、`metrics`、`by_ability`、`value/n/null/absent`） | 不变 | 复用同一聚合代码，数值与同内容文件模式一致 |

冻结目录模式校验顺序（全部在 `_write_json(destination, report)` 之前完成，失败即 `TrainingLoopError("EVAL_SET_INVALID", …)`，不创建/不修改 `--out`）：

1. `_inspect_frozen_eval_set(eval_set_dir)` 的目录自洽检查 2-14 与 16 全部为真（manifest 存在/解析/schema、文件 exists/bytes/sha256/rows、行 schema 恰 3 键、sample_key 唯一、重算 digest/row_count/ability_keys/samples_by_ability 与 manifest 一致、split=="test"）。
2. 与 `run.package` 绑定：`manifest.package_id == run["package"]["package_id"]`、`manifest.dataset_id == run["package"]["dataset_id"]`、`manifest.package_manifest_sha256 == run["package"]["package_manifest_sha256"]`；任一缺失或不等 → `EVAL_SET_INVALID`。
3. 通过后才 `_load_eval_results(results_path, eval_by_key)` 并聚合、写盘。

## 4. 调用链 / 数据流

### 4.1 `export-eval-set --package DIR --out DIR`（`obs_loop.export_eval_set`）

1. `package_dir` 或 `package_manifest.json` 缺失 → `TrainingLoopError("PACKAGE_MISSING")`。
2. `obs_export.validate_training_package(package_dir)`：`valid` 非真 → `TrainingLoopError("PACKAGE_INVALID", details={failed_checks,…})`。
3. 读 `package_manifest.json` 原始字节并解析；复刻 `admit_training_package` 的 readiness 判定（`readiness` 为 dict、`ready is True`、`status ∈ {ready, ready_with_warnings}`、`failed_blockers` 为空）→ 不满足则 `PACKAGE_NOT_READY`（legacy v19 包无 readiness 块即此码）。
4. 读 `package_dir/splits/test.jsonl`（`_read_jsonl`）：0 行 / 任意行缺非空 `sample_key` 或 `ability.ability_id` / `ability.version` / `sample_key` 重复 → `TrainingLoopError("EVAL_SET_INVALID")`。
5. 内存投影、按 `sample_key` 升序排序、canonical JSONL 编码为 bytes；用 `load_eval_set` 同算法得到 digest/rows/abilities/samples_by_ability；组装 manifest bytes。全部在内存完成（任何失败均未写盘）。
6. 通过后 `out_dir.mkdir(parents=True, exist_ok=True)`，先写 `eval_set.jsonl` 再写 `eval_set_manifest.json`（manifest 作为提交标记）。
7. 返回/打印摘要 JSON：`{schema: "bench-observation-eval-set-export.v1", package_id, dataset_id, package_manifest_sha256, split:"test", row_count, ability_keys, out_dir, eval_set_path, eval_set_sha256, eval_set_digest, manifest_path, eval_set_manifest_sha256}`（路径为 resolve 后绝对路径，仅出现在 stdout，不写入 manifest）。

### 4.2 `validate-eval-set --package DIR --eval-set DIR`（`obs_loop.validate_eval_set`）

1. `package_valid = validate_training_package(package_dir)`；若 valid：读 `package_manifest.json` 原始字节（`package_id`、`source.dataset_id`、`package_manifest_sha256`），读包内 `splits/train.jsonl`、`splits/validation.jsonl`、`splits/test.jsonl` 建 `train_keys`、`validation_keys`、`test_abilities{sample_key: (ability_id, version)}`。
2. `_inspect_frozen_eval_set(eval_set_dir)` 读 `eval_set_manifest.json` 与 `eval_set.jsonl`，逐项产出 §3.3 的 checks 2-16 与解析结果。
3. 追加 checks 17-19（包测试集对照）与 check 1 `package_valid`。
4. 按 §3.3 聚合 `errors` / `failed_checks` / `valid`，返回 JSON；CLI `_print(result)`，`exit 0 if valid else 1`。

### 4.3 `build-eval-report --run DIR --eval-set PATH --results FILE [--out FILE]`

- `PATH` 为目录 → §3.4 冻结目录分支；`TrainingLoopError("EVAL_SET_INVALID")` 由既有 `cmd_build_eval_report` 捕获 → stderr `build-eval-report: {"code": "EVAL_SET_INVALID", ...}`，`_loop_exit_code` 对 `EVAL_SET_INVALID` 仍返回 2（非零，保持既有口径）；写盘前失败故 `--out` 不被创建/修改。
- `PATH` 为普通文件 → 保持既有 `load_eval_set` + 原 core/report 构造，零改动。

### 4.4 退出码表

| 命令 | 0 | 1 | 2 |
| --- | --- | --- | --- |
| `export-eval-set` | 成功 | `PACKAGE_MISSING` / `PACKAGE_INVALID` / `PACKAGE_NOT_READY` / `EVAL_SET_INVALID` | argparse 用法错误 |
| `validate-eval-set` | `valid=true` | `valid=false`（含 `PACKAGE_INVALID` / `EVAL_SET_LEAKAGE` / `EVAL_SET_INVALID`） | argparse 用法错误 |
| `build-eval-report`（不变） | 成功 | 其他 `TrainingLoopError` | `EVAL_SET_INVALID` / `EVAL_RESULTS_INVALID` 等 usage_codes（既有行为） |

## 5. 关键设计取舍与备选方案

- **D1 模块归属：全部落在 `training_loop.py`，不新建 `eval_set.py`**。理由：`TrainingLoopError`、`_canonical_json`、`_sha256_file`、`_write_json`、`_read_jsonl`、`load_eval_set` 都在 `training_loop.py`，`build_eval_report` 也在此；拆新模块会产生 `training_loop ↔ eval_set` 循环引用或重复 digest 算法。备选（新模块 + 共享原语下沉）改动面更大，否。
- **D2 `validate-eval-set` 全量聚合检查，不 fail-fast**。理由：规格明确要求「即使同时存在 manifest/文件 digest 不一致也保留 `EVAL_SET_LEAKAGE`」；聚合输出 `checks/failed_checks` 可审计。备选（遇错即返）无法同时给两类错误码，否。
- **D3 共享检查器 `_inspect_frozen_eval_set`**：`validate-eval-set` 与 `build-eval-report` 目录模式复用同一套目录自洽判定（checks 2-16），差异只在包/run 绑定与泄漏/覆盖检查，避免两处规则漂移。
- **D4 路径类型分流用 `Path.is_dir()`，不新增参数**：`--eval-set` 保持单一参数，旧裸 JSONL 文件路径不进入新分支；目录缺 manifest/文件一律 `EVAL_SET_INVALID`（规格口径）。
- **D5 旧 `report_id` 保值**：仅冻结目录模式把 `eval_set_manifest_sha256` 加入 `core`；裸 JSONL 模式 core 与序列化字段完全不动（`eval_set` 块也不扩展）。由 `acc-ability-training-loop-2` 固定 `report_id=obs-eval-f56343a6f9b94da0` 与 loop-3 守护。
- **D6 导出前置校验复用 `validate_training_package` + 复刻 readiness 判定**，不改 `admit_training_package` 现有逻辑/错误 details（避免回归）；pytest 用同一组包（v19 legacy 无 readiness、blocked 包、invalid 包）对照 export 与 admit 的拒绝码。`validate-eval-set` 按规格只要求 `valid=true`，不要求 readiness=ready。
- **D7 manifest/报告的可复算性**：manifest 无时间戳/路径/主机信息；`eval_set.digest` 直接复用 `load_eval_set` 的 canonical digest（`ability_key` 注入规则同 `_ability_key`）；`eval_set.sha256` 是文件原始字节 sha256，两者职责分明（字节完整性 vs 语义 digest）。
- **D8 写盘原子性边界**：所有校验/序列化在内存完成后才 `mkdir`/写文件；规格只要求失败（校验/用法失败）不写出或改动产物；不引入额外临时文件协议。

## 6. 兼容与迁移风险结论

| 风险 | 影响面 | 结论 / 缓解 | 守护证据 |
| --- | --- | --- | --- |
| 改 `build_eval_report` 改变旧裸 JSONL 报告字节或 `report_id` | 既有 `us-ability-training-loop` 证据、`apply-eval-gate` 基线比对（读 `eval_set.digest`） | **低风险**：文件模式走原代码路径与 core；新增字段只在目录模式加入 | `acc-ability-training-loop-2`（report_id=obs-eval-f56343a6f9b94da0）、`acc-ability-training-loop-3`、既有 loop pytest、新 heldout_eval 旧用法回归用例 |
| `EVAL_SET_INVALID` 的 CLI 退出码在 build-eval-report 仍是 2 而非 1 | 规格只要求「非零退出」 | **无冲突**：保留 `_loop_exit_code` 既有映射（`EVAL_SET_INVALID` ∈ usage_codes → 2） | heldout_eval 断言 `returncode != 0` 且 stderr 含 `EVAL_SET_INVALID` |
| 目录模式与 validate-eval-set 规则不一致 | 冻结目录报告被接受但 validate-eval-set 拒绝（或反之） | **已消除**：共享 `_inspect_frozen_eval_set`（D3） | heldout_eval 两处测试用同一反例目录 |
| readiness 前置判定与 `admit_training_package` 漂移 | 导出接受了 admission 拒绝的包 | **已缓解**：复刻同一判定条件（D6），pytest 对照 v19 legacy / blocked 包 | `test_heldout_eval_export_rejects_not_ready_and_invalid_packages` |
| 泄漏反例同时触发 digest 不一致导致丢失 `EVAL_SET_LEAKAGE` | 验收场景 2 | **已消除**：错误聚合保留全部 code（D2） | pytest 泄漏用例 + 探针反例 |
| 目录路径与既有裸 JSONL 同名混淆 | 旧调用方传目录会从 `IsADirectoryError` 变 `EVAL_SET_INVALID` | **可接受**：属错误路径归一化为具名错误，无既有测试/调用依赖旧异常形态 | 全量 `-k heldout_eval` + 现有 loop 测试 |
| 迁移成本 | 数据/接口 | **零迁移**：不新增数据库/服务/环境变量；评估集是显式 `--out` 文件系统目录，不写 `obs-training-exports` 根目录；旧手工 JSONL 继续可用 | — |
| 跨仓实现边界 | 上游为独立 git worktree（`zhiyantai-internal-ability-obs-20261229`，clean @1448119） | 实现阶段需在该仓改 `training_loop.py`/`bench_obs.py`/`tests`，并在本仓改探针脚本；两处都在本机可写工作树，不 push | spec 验证命令直接 cd 上游跑 pytest |
| 规格样例归属笔误 | 180d536b 属 validation 而非 train | **已修正**：spec v0.3.0 勘误 | `validateObjectDocument` 复验 |

## 7. 验证策略（测试层级、关键用例、命令）

### 7.1 上游 pytest（`tests/test_bench_obs_runtime.py`，函数名含 `heldout_eval`）

用例（自建 fixture：用 `temp_db` + 既有真实 export→package 管线生成小型 ready 包，或对 v24 形状包做 tmp 复制；不依赖绝对路径）：

1. `test_heldout_eval_export_manifest_repeatability_and_validation(tmp_path, temp_db)`：两次 `export_eval_set` 字节/sha256 一致；3 键行按 sample_key 升序且无训练正文键；manifest 绑定 package_id/dataset_id/package_manifest_sha256/split=test/row_count/ability_keys/samples_by_ability/eval_set.{rows,bytes,sha256,digest}；manifest 无时间戳/绝对路径；`validate_eval_set` valid=true、`failed_checks=[]`；CLI `export-eval-set`/`validate-eval-set` exit 0；非 ready（无 readiness 块）包 → `PACKAGE_NOT_READY` 且不产产物；invalid 包 → `PACKAGE_INVALID`；test split 0 行/缺 ability 字段 → `EVAL_SET_INVALID` 且不产产物。
2. `test_heldout_eval_validation_rejects_leakage_unknown_and_tamper(tmp_path, temp_db)`：train / validation sample_key 替换 → exit 1、`EVAL_SET_LEAKAGE` 且 `sample_keys` 含泄漏键（同时保留 `EVAL_SET_INVALID` 若 digest 不一致）；未知 sample_key → `EVAL_SET_INVALID`；篡改 `eval_set.sha256` / `eval_set.digest` / `row_count` / `package_manifest_sha256` → `EVAL_SET_INVALID`；`validate-eval-set` 对非 ready 但 valid 的包仍可校验；包 invalid → `failed_checks` 含 `package_valid`、`errors[].code` 含 `PACKAGE_INVALID`。
3. `test_heldout_eval_report_directory_binding_and_legacy_jsonl_compat(tmp_path, temp_db)`：合法冻结目录 → 报告顶层 `eval_set_manifest_sha256`、`eval_set_digest`，`eval_set` 块 5 个新字段，重跑同 `report_id` 同字节，指标与同内容文件模式一致；invalid 目录（缺 manifest、digest/row_count 不一致、额外字段行、重复 sample_key、与 run.package 绑定不符）→ `TrainingLoopError` code `EVAL_SET_INVALID`、CLI 非零且 stderr 含 `EVAL_SET_INVALID`、`--out` 不产生；旧裸 JSONL 用法报告无新顶层字段且 `report_id` 公式不变。

### 7.2 本仓探针（`scripts/test-ability-training-stories.mjs`）

- `acc-ability-training-heldout-eval-1`：v24 包两次 `export-eval-set` 到 tmp 两目录 → 两文件均存在且逐字节/sha256 相同；`eval_set.jsonl` 3 行三键、按 sample_key 升序、ability 映射符合 §3.1、无 `messages/response` 键；manifest 顶层/`eval_set` 字段符合 §3.2（含 `package_manifest_sha256` 实测值 11684a…、`eval_set.sha256`/`bytes`/规范 digest 6a4254…、无时间戳/绝对路径）；`validate-eval-set` exit 0、`valid=true`、`failed_checks=[]`、`eval_set_manifest_sha256` 等于 manifest 文件 sha256。
- `acc-ability-training-heldout-eval-2`：合法目录 → `setupLoop` 的 run + 3 行 test results 生成报告（exit 0），断言 `eval_set_manifest_sha256`、`eval_set_digest`、`eval_set` 块字段、与文件模式同 metrics、重跑同 report_id；反例（tmp 副本）：validation 键 `180d536b…` 与 train 键 `d3336527…` 替换 → `validate-eval-set` exit 1、`errors[].code` 含 `EVAL_SET_LEAKAGE` 且 `sample_keys` 列出该键；未知 sample_key → `EVAL_SET_INVALID`；篡改 `manifest.eval_set.digest` / `eval_set.sha256` → `EVAL_SET_INVALID`；`build-eval-report` 对 invalid 目录 exit 非零、stderr 含 `EVAL_SET_INVALID`、`--out` 文件不存在；旧裸 JSONL（`writeLoopInputs` 9 行 + `buildLoopReport`）仍得 `report_id=obs-eval-f56343a6f9b94da0`。

探针只写 `os.tmpdir`，只读 v24 包与上游 CLI，不改导出根目录/上游仓。运行命令（三个环境变量指向本机只读上游与导出根）：

```bash
ABILITY_TRAINING_UPSTREAM_REPO=/Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 \
ABILITY_TRAINING_EXPORTS_DIR=/Users/chengsishi/finddata/obs-training-exports \
ABILITY_TRAINING_PYTHON=/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python \
node scripts/test-ability-training-stories.mjs --story us-ability-training-heldout-eval --scenario acc-ability-training-heldout-eval-1
# 同上，--scenario acc-ability-training-heldout-eval-2
```

### 7.3 回归与文档校验

```bash
cd /Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 && /Users/chengsishi/finddata/law-bench-internal/.venv/bin/python -m pytest -q tests/test_bench_obs_runtime.py -k heldout_eval
# 既有 loop 回归（旧裸 JSONL / report_id 不变）
ABILITY_TRAINING_UPSTREAM_REPO=… ABILITY_TRAINING_EXPORTS_DIR=… ABILITY_TRAINING_PYTHON=… node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-2
# 规格对象与蓝图 strict
node --input-type=module -e "import { validateObjectDocument } from './lib/development-doc-objects.js'; …"   # 同 spec verification 第 1 条
node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml   # 蓝图不改，仅复核
```

## 8. 规格覆盖核对矩阵

| 规格条目 | 设计章节 | 关键验证 |
| --- | --- | --- |
| REQ-HELDOUT-01 导出确定性 & 门禁/错误码 | §2.1 §3.1 §4.1 §4.4 | pytest 用例 1；探针场景 1 |
| REQ-HELDOUT-02 manifest 绑定/序列化 | §2.1 §3.2 §5-D7 | pytest 用例 1；探针场景 1 |
| REQ-HELDOUT-03 validate-eval-set 检查/错误码 | §3.3 §4.2 §5-D2/D3 | pytest 用例 2；探针场景 1+2 |
| REQ-HELDOUT-04 build-eval-report 分流/绑定/兼容 | §3.4 §4.3 §5-D4/D5 | pytest 用例 3；探针场景 2；loop-2/3 回归 |
| REQ-HELDOUT-05 可复跑证据（探针 + pytest -k） | §7.1 §7.2 §7.3 | 上述全部命令 |

## 9. 规格勘误记录（design 阶段）

- `pkt-003-spec` v0.2.0 → v0.3.0：REQ-HELDOUT-03 验收样例中 `180d536b-84e0-43bd-98ec-b4eb99f6ad99` 经实测属 v24 **validation** split（train split 为 `d3336527-…` 等 5 键），已改准并补 train 样例；需求、接口与验证口径不变。