# 模型训练记忆方案

## 定位

本技能把「模型训练记忆」做成 Pack 级可复用方案，而不是把聊天历史或训练样本正文塞给模型：底层使用永忆（`fd-memory`），上层按五种有类型记忆组织，读写都走显式页键与证据摘要。Pack 的 `memory` 声明为 `store.home=member`、`read.scope=own+shared`、`read.budget=1200`、`write.authority=private`、`process.distill=on`。

## 五种记忆类型

先调用工具 `model_training_memory_recipe`（可按 `type` 过滤）读取机器可读配方：

- `run_memory`：一次训练运行的数据/包摘要、训练配置、adapter 摘要与结论；页键 `model-training/run/{dataset_id}/{job_id}/{run_id}`。
- `decision_memory`：评估门禁阈值、基线、failure_reasons、晋升/阻塞/回滚裁决；页键 `model-training/decision/{adapter_id}/{report_id}`。
- `evidence_memory`：数据集/训练包/冻结评估集/评估报告/作业/运行的摘要索引；页键 `model-training/evidence/{dataset_id}/{digest}`。
- `preference_memory`：任务目标指标、门禁阈值偏好、基线策略、合规约束与审批习惯；页键 `model-training/preference/{task_key}`。
- `artifact_index`：adapter 注册摘要、active 指针、回滚目标与推理加载入口；页键 `model-training/artifact/{adapter_id}`。

## 场景配方（读什么、写什么）

| 场景 | 先读 | 结束后写 |
|---|---|---|
| 继续上一轮训练 | `preference` → `artifact_index` → `run` → `decision` | 新的 `run_memory`，并在 `artifact_index` 追加候选 adapter |
| 准备评估门禁 | `preference` → `run` → `evidence` | `decision_memory`（阈值、failure_reasons、裁决） |
| 审计为何晋升/阻塞/回滚 | `decision` → `evidence` → `artifact_index` | 追加更正或人工复核条目，不覆盖旧条目 |
| 推理运行时取 active adapter | `artifact_index` → `decision` | 解析成功后记录 active 指针与 digest；滞后则标 stale |

## 读写纪律

1. 读：优先 `memory_query` / `memory_read_page` 取配方指定的键；共享记忆只读与当前任务相关的裁决和偏好，不拉全量历史。
2. 写：运行摘要与偏好默认 `memory_write_page` 写入 private；只有人类显式确认的裁决、adapter 版本和跨任务偏好才可提升为 shared。
3. 每次写入必须带 `pack_id=model-training`、`ontology_version`、`evidence_digest`、`written_by_session`、`written_at`；缺失的证据字段写 `null/unavailable`，不猜。
4. `decision_memory` 与 adapter 注册审计 append-only；同一 `report_id` 的新裁决另起条目并显式引用旧条目。
5. `artifact_index` 只是索引，真源是 adapter registry 的 `active.json` 与审计序；记忆落后时标记 stale，不自行改 active。

## 护栏

- 永不把原始训练样本/评估样本正文、模型权重、adapter 二进制、凭据或连接串写入记忆。
- 不把未过门禁的指标、推测补全值或 fixture 结果写成事实；缺失值保持 `null/unavailable`。
- 记忆只辅助召回，不能替代 `validate-adapter-registry`、`apply-eval-gate` 等门禁裁决。
- 用户明确纠正偏好时，更新 `preference_memory` 并保留旧值摘要与 `revised_at`，不保留互相矛盾的当前偏好。