# 模型训练工作流

## 定位

本 Pack 是「模型训练」的交付壳：负责把一组全局、可版本化的训练 Ability 编排成可复现的闭环，不复制训练内核，也不绑定单一模型、厂商 chat template 或 harness。它服务企业与个人训练专属决策模型（分类、排序、打分、路由、抽取等），不把 fixture 结果冒充真实训练结论。

## 能力编排

按任务阶段选择并加载对应的全局 Ability（`abilityRefs` 中的 `model-training-*`）：

1. `model-training-lineage`：采集 ability 版本、谱系与 spawn 挂载快照。
2. `model-training-data-export`：导出、校验、合并、对比训练数据，并用显式 preset 判定就绪。
3. `model-training-package`：把 ready 导出打成自描述训练包并校验完整性。
4. `model-training-job`：准备训练作业并调用外部 trainer 执行（或记录预构建 adapter）。
5. `model-training-eval-set`：冻结 held-out 评估集并做防泄漏校验。
6. `model-training-eval-report`：聚合逐 ability 评估报告与多报告稳健性区间。
7. `model-training-eval-gate`：执行评估阈值门禁，只通过时晋升 adapter。
8. `model-training-adapter-registry`：校验 provenance/文件摘要/active 指针并显式回滚。
9. `model-training-adapter-consumption`：推理运行时只读解析 active adapter 加载计划。
10. `model-training-loop-api`：生成确定性闭环索引并以同源只读 API 暴露状态。

## 工具面（Toolkit / 记忆 / 本体）

- **`training-loop` toolkit（MCP `model-training`）**：通过 `model_training_cli` 调用外部 `bench_obs.py` 闭环命令（导出校验、打包、作业准入/运行、冻结评估集、评估报告、门禁、adapter 回滚与只读解析）；通过 `model_training_ontology` / `model_training_ontology_validate` 读取与校验模型训练本体。没有配置 `MODEL_TRAINING_CLI` 时工具会明确报 `MODEL_TRAINING_CLI_NOT_CONFIGURED`，不得假装执行过。
- **`training-memory` toolkit（MCP `fd-memory`）**：按 `model-training-memory` 技能的五类记忆读写运行、裁决、证据、偏好与 adapter 索引；只存摘要与证据，不存原始训练/评估样本。
- **`training-ontology` toolkit（MCP `model-training`）**：用版本化本体 `model-training-ontology/1` 约定 8 类实体、11 类关系、10 类事件和 `validate_event` 事件契约；产物先过 `model_training_ontology_validate` 再进入下一步。

## 标准闭环

1. 明确决策任务、标签与验收指标，确认数据来源、目标 ability 与外部 GPU/trainer 资源边界；先读偏好记忆与 active adapter 索引（`model-training-memory`）。
2. 用 `model-training-lineage` 与 `model-training-data-export` 从观测事实导出训练数据，运行 `validate-export` 与 `assess-export`；blocked 时停下来列出具名 blocker，不绕过门禁。
3. 用 `model-training-package` 生成训练包并跑 `validate-package`，确认 package manifest、数据卡与泄漏诊断。
4. 用 `model-training-job` 生成确定性作业清单，再把真实训练交给外部 trainer 与 GPU；记录预构建 adapter 时如实标注来源，fixture 只验证契约。
5. 用 `model-training-eval-set` 冻结 held-out 集，收集外部 evaluator 结果后用 `model-training-eval-report` 生成报告与稳健性汇总。
6. 用 `model-training-eval-gate` 做晋升裁决；失败则保持当前 adapter 并给出原因。
7. 推理运行时通过 `model-training-adapter-consumption` 只读解析 active adapter；需要回退时由有权限的操作者显式调用 `rollback-adapter`。
8. 每个阶段结束按 `model-training-memory` 写入对应记忆摘要，并用 `model_training_ontology_validate` 校验关键产物；门禁、晋升或回滚裁决必须追加 `decision_memory`，不覆盖旧结论。

## 护栏

- 真实 GPU QLoRA/SFT、权重加载与推理评估属于外部资源边界；没有真实运行证据时必须直说，不得编造指标或权重。
- 不自动修复泄漏、不自动重切 split、不改训练行或评估样本来通过门禁。
- 缺失观测与缺失标签保持 null/unavailable，不估算、不补 0。
- 训练、评估、晋升与回滚仍是显式 CLI 控制面；只读 API 不承担写操作。
- 命令参数以 `python scripts/bench_obs.py <command> --help` 的真实输出为准，结论必须带命令、输出与退出码依据；通过 MCP 调用时使用 `model_training_cli`，不要绕过工具面在回复里伪造执行结果。