# ability-training-adapter-provenance-evidence Specification

## Purpose

锁定 `ability-training` 蓝图 `us-ability-training-adapter-provenance` 两条验收场景的证据口径：训练配置与 `adapter_manifest.json` 声明并校验基础模型版本、tokenizer 与 PEFT 格式 provenance；run record、adapter record、active 指针与 adapter-status 暴露 provenance；`validate-adapter-registry` 对缺失或篡改报具名 failed_check。证据以基于 v24 真实 ready 包、在临时目录运行上游 CLI 与确定性 fixture trainer 的只读可复跑探针为准；不运行真实 GPU 训练，fixture adapter 不作为可用模型权重。

## ADDED Requirements

### Requirement: acc-ability-training-adapter-provenance-1 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-provenance --scenario acc-ability-training-adapter-provenance-1` SHALL 核验：缺/非法 `base_model_revision`/`adapter_format`/可选 tokenizer 字段的 config 报 `CONFIG_INVALID`；合规 manifest 的 run 记录 `adapter_manifest_digest` 与六键 `adapter_provenance`；缺 manifest 或不匹配报 `ADAPTER_MANIFEST_INVALID` 且不写 `training_run.json`；`adapter_manifest.json` 计入 adapter 文件 digest。

#### Scenario: 配置与 manifest provenance 校验，合规 run 记录摘要与六键 provenance

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-provenance --scenario acc-ability-training-adapter-provenance-1`
- **THEN** 退出 0 并输出 `pass us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-1`：8 类非法 config（缺 `base_model_revision`/缺 `adapter_format`/空字符串/纯空白/非字符串/数组/`tokenizer` 空字符串/`tokenizer_revision` 数字）执行 `prepare-training-job` 均退出 2 且 stderr 含 `CONFIG_INVALID`、不创建 job 输出目录；合规 config（minimal/null 可选/full）的 `training_job.json.config` 保留 provenance 字段且 `config_hash`/`job_id` 非空，更换 `base_model_revision` 改变 `config_hash` 与 `job_id`；合规 `adapter_manifest.json`（schema=`bench-observation-adapter-manifest.v1`）使 `run-training-job` 退出 0 并写 `training_run.json`，`adapter_manifest_digest` 等于 manifest 原始字节 sha256、`evidence.adapter_manifest_digest` 镜像同值、`adapter.files['adapter_manifest.json']` 含 sha256 与 bytes、`adapter_provenance` 恰为 `base_model`/`base_model_revision`/`tokenizer`/`tokenizer_revision`/`adapter_format`/`peft_config` 六键，由 `adapter.files` 全量摘要映射复算的 `adapter_digest`、`adapter_id` 与 `run_id` 均一致，重跑复现同一结果，仅改 manifest 的 `peft_config` 即改变 `adapter_digest`/`adapter_id`/`run_id`；17 例（15 类）manifest 反例（缺 manifest、非 JSON、非对象、目录、schema 不符、缺三必填任一、`base_model`/`base_model_revision`/`adapter_format`/`tokenizer`/`tokenizer_revision` 不一致、可选 tokenizer 空字符串/非字符串、`peft_config` 为字符串/数组）均报 `ADAPTER_MANIFEST_INVALID`（退出码 1）且不写 `training_run.json`；prebuilt adapter 目录带合规 manifest 成功且 `peft_config=null`、缺 manifest 报 `ADAPTER_MANIFEST_INVALID`、目录不存在报 `ADAPTER_MISSING`。

### Requirement: acc-ability-training-adapter-provenance-2 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-provenance --scenario acc-ability-training-adapter-provenance-2` SHALL 核验 apply-eval-gate、rollback-adapter、adapter-status 与 validate-adapter-registry 对 provenance 的暴露与具名校验，并保持既有 audit 事件顺序与 seq 语义。

#### Scenario: registry 暴露 provenance 且缺失/篡改报具名 failed_check

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-provenance --scenario acc-ability-training-adapter-provenance-2`
- **THEN** 退出 0 并输出 `pass us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-2`：fresh gate-fail 不写 adapter record/active 且不生成 adapters 目录；A 登记后 `adapters/<A>.json` 顶层含 `base_model`/`base_model_revision`/`adapter_format`/`adapter_manifest_digest`（与 run 的 provenance 一致）及 `tokenizer`/`tokenizer_revision`/`peft_config`，active 与返回 payload.active 带同四字段，audit `adapter_registered` seq=2；B 低分被 max_drop 阻止时 active 仍为 A、audit `promotion_blocked` seq=3 的 `rollback_basis` 与 `preserved_active` 带 A 四字段；B 高分晋升时 active 带 B 四字段且 `previous_adapter_id=A`、audit `adapter_promoted` seq=4 的 `rollback_basis` 为 A 四字段；`rollback-adapter` 回 A 带 A 四字段、audit `adapter_rolled_back` seq=5；`adapter-status` 退出 0、valid=true、active 与 2 个 adapters[] 均带四字段、audit 事件序列为 `promotion_blocked→adapter_registered→promotion_blocked→adapter_promoted→adapter_rolled_back` 且 seq 为 1..5；`validate-adapter-registry --registry <dir>` 退出 0、JSON 含 `valid`/`failed_checks`/`checks`/`active`/`adapter_count`/`audit_count`/`warnings`，valid=true、`failed_checks=[]`、adapter_count=2、audit_count=5，且 `adapter_provenance_present:<id>`、`adapter_manifest_digest_matches:<id>`、`adapter_files_digest_matches:<id>`、`active_provenance_matches` 均为 ok；11 类篡改副本中删除 record 的 `base_model`/`base_model_revision`/`adapter_format`/`adapter_manifest_digest` 报 `adapter_provenance_present:<id>`，改 `adapter_manifest_digest` 报 `adapter_manifest_digest_matches:<id>`，改 `adapter_files['adapter_manifest.json'].sha256` 同时报 `adapter_manifest_digest_matches:<id>` 与 `adapter_files_digest_matches:<id>`，改其它文件摘要报 `adapter_files_digest_matches:<id>` 且不报 `adapter_manifest_digest_matches:<id>`，改 active 四字段任一报 `active_provenance_matches`，且每次篡改下 `validate-adapter-registry` 退出 1、`adapter-status` 退出 1 且 `failed_checks` 与之一致；4 类 run provenance 破坏（缺 `adapter_manifest_digest`、缺 `adapter_provenance`、六键缺一、摘要与 `adapter.files` 不一致）执行 `apply-eval-gate` 退出 1 且 stderr 含 `ADAPTER_MANIFEST_INVALID`，不写 gate 输出、不新增 adapter record、不移动 active.json、不追加审计事件。

### Requirement: 声明与蓝图双侧登记

`openspec/changes/ability-training-adapter-provenance-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明两条场景；`product-blueprints/ability-training.yaml` 的 `us-ability-training-adapter-provenance` MUST 在 `links.changes` 登记本 change、`links.repos` 含 `zhiyantai-internal` 且 `status` 保持 `draft`、验收场景文案不变。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-training-adapter-provenance-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 前者输出 `ability-training-adapter-provenance-evidence: 2 scenario declaration(s) valid`（exit 0），后者 strict 通过且故事 `status` 仍为 `draft`