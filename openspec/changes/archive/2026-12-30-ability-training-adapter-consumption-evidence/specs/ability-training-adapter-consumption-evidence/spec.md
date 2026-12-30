# ability-training-adapter-consumption-evidence Specification

## Purpose

锁定 `ability-training` 蓝图 `us-ability-training-adapter-consumption` 两条验收场景的证据口径：按 registry active 指针只读解析并重校验 active adapter 目录与 provenance，写出确定性 13 键 `active_adapter.json`（`schema=bench-observation-active-adapter.v1`），切换与回滚（A→B→A）随 active 指针即时生效且同一 active 重复输出字节一致；文件缺失、内容或摘要漂移、provenance 不一致分别具名 fail-closed 且不写出/不覆盖输出、不改 active 指针；回滚到有效已登记 adapter 后解析恢复成功。证据以在临时目录运行上游 CLI 的只读可复跑探针为准。

## ADDED Requirements

### Requirement: acc-ability-training-adapter-consumption-1 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-consumption --scenario acc-ability-training-adapter-consumption-1` SHALL 核验 active adapter 只读解析的 13 键输出契约、字段与 record/run/manifest 一致性、A→B→A 即时切换与字节确定性，以及解析只读不复制权重。

#### Scenario: active=A、晋升 B、回滚 A 三次解析均校验通过且字节确定

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-consumption --scenario acc-ability-training-adapter-consumption-1`
- **THEN** 退出 0 并输出 `pass us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-1`：通过门禁登记且 record 含 `adapter_dir`、`run_dir`、`adapter_manifest_digest` 与 provenance 的 adapter A，先晋升 B 再 `rollback-adapter` 回到 A；依次在 active=A、晋升 B 后、回滚 A 后执行 `resolve-active-adapter --registry REG --out ACTIVE_JSON` 均 exit 0 并输出 `schema=bench-observation-active-adapter.v1` 的 13 键 `active_adapter.json`（`adapter_id`、`adapter_digest`、`run_id`、`adapter_dir`、`base_model`、`base_model_revision`、`tokenizer`、`tokenizer_revision`、`adapter_format`、`peft_config`、`adapter_manifest_digest`、`verified_files_digest`）；字段与 record/run/manifest 一致、`verified_files_digest==adapter_digest` 且等于对 `adapter_dir` 内文件重算摘要；解析结果随 active 指针即时变化（A→B→A）且同一 active 下重复输出字节一致；解析命令只读，不修改 registry/active/audit 且不复制 adapter 权重；空 registry 报 `NO_ACTIVE_ADAPTER` 且不产出 `--out`

### Requirement: acc-ability-training-adapter-consumption-2 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-consumption --scenario acc-ability-training-adapter-consumption-2` SHALL 核验缺文件、内容或摘要漂移、provenance 不一致三类反例的具名 fail-closed 拒绝、输出与 registry 零副作用，以及 rollback 到有效 adapter 后的恢复。

#### Scenario: 缺文件/篡改/provenance 不一致均具名拒绝且不写输出，回滚后恢复成功

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-consumption --scenario acc-ability-training-adapter-consumption-2`
- **THEN** 退出 0 并输出 `pass us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-2`：active adapter 目录删除文件报 `ACTIVE_ADAPTER_MISSING`；修改权重内容、新增未记录文件或篡改 `adapter_manifest` 报 `ACTIVE_ADAPTER_MUTATED`；adapter record 与 run、manifest、active provenance 不一致报 `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`；全部反例均非零退出（exit 1）且不写出或覆盖 `active_adapter.json`，也不自动改动 active 指针；失败前后 registry 的 active/audit 与 adapter 文件指纹保持不变；失败后对另一有效已登记 adapter 执行 `rollback-adapter` 再解析恢复成功

### Requirement: 声明与蓝图双侧登记

`openspec/changes/ability-training-adapter-consumption-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明两条场景；`product-blueprints/ability-training.yaml` 的 `us-ability-training-adapter-consumption` MUST 在 `links.changes` 登记本 change、`links.repos` 含 `zhiyantai-internal` 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-training-adapter-consumption-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 前者输出 `2 scenario declaration(s) valid`（exit 0），后者 strict 通过且故事 `status` 仍为 `draft`