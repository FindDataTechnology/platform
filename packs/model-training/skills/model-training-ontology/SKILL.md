# 模型训练本体

## 定位

模型训练本体是 Pack 的版本化领域资产 `packs/model-training/ontology/model-training-ontology.json`（`schema=model-training-ontology/1`），通过 `model-training` MCP 工具暴露；它约束训练闭环里的实体身份、关系、事件契约、量纲与不变量，不复制训练内核。平台当前没有通用 `manifest.ontology` 顶层字段，因此本体以 Pack 资产 + 技能 + 工具校验三件套落地，而不是伪造一个平台不解析的字段。

## 本体三层

- **实体（8 类）**：`training_dataset`、`training_package`、`training_job`、`training_run`、`eval_set`、`eval_report`、`adapter`、`gate_decision`。每类带身份字段、产物文件、必填字段与不变量（例如 `training_package.readiness.ready=true` 才可准入训练作业）。
- **关系（11 类）**：`derived_from`、`packaged_as`、`admitted_as`、`executes`、`produces_adapter`、`frozen_from`、`tested_by`、`reported_by`、`decided_by`、`promoted_to`、`rolled_back_to`。
- **事件（10 类）**：`dataset_exported`、`package_built`、`training_job_prepared`、`training_run_recorded`、`eval_set_frozen`、`eval_run_recorded`、`gate_evaluated`、`adapter_promoted`、`adapter_rolled_back`、`active_adapter_resolved`。

## 事件层契约

事件写入必须过 `validate_event` 写闸，四要素缺一不可：

1. `event_kind = "event"`；
2. `event_type` 必须属于上述 10 个事件类型的闭集；
3. `occurred_at` 必填且为 ISO-8601；`ends_at` 可选但不得早于 `occurred_at`；
4. `external_key` 必填且前缀为 `event:<event_type>:`。

参与者不要塞进事件字段，写成关系边：`actor_of`（entity → event）与 `affects`（event → entity），两条边都不省略。

## 工具用法

1. 读本体：调用 `model_training_ontology`（可传 `section`：`entities` / `relations` / `events` / `event_contract` / `measurement` / `lifecycle` / `guardrails`）。
2. 校验产物：调用 `model_training_ontology_validate`，传 `artifact_kind` 与 `artifact`（或 `path`）。工具按实体必填字段和事件契约返回 `{ ok, entity_kind, errors[] }`，不补值、不修数据。
3. 量纲统一先看 `measurement.units`：accuracy/precision/recall/f1 为 `[0,1]` 比例且可空，count/bytes/duration_ms 为非负整数，digest 为 sha256 十六进制；缺失值保持 null/unavailable。

## 护栏

- 本体只定义契约与证据关系，不把 fixture 或单测当作真实训练/权重加载结论。
- 校验失败时 fail-closed 并返回具名错误，不自动修复泄漏、不自动重切 split、不改训练行或评估样本来通过门禁。
- 新增实体/事件类型必须升版本并保持向后兼容；不要在 Pack 里自造与平台 `bench.ontology` 同名的冲突字段。
- 本体 provider 可替换：业务本体扩展放在 `ontology_ext`/领域资产中，不把私有概念树写进全局 Ability 内核。