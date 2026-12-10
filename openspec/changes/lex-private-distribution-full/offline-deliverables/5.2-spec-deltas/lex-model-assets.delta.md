# Delta: lex-model-assets (for lex-private-distribution-full)

> 此 delta 随 `lex-private-distribution-full` 归档时同步至主 spec `specs/lex-model-assets/spec.md`。
> 仅更新边界注记，不改动既有 REQUIREMENTS。
> **2026-12-08 状态复核**：本 delta 对应 task 1.1 / 1.2 **未交付（BLOCKED_ENV）**，主 spec 注记在归档前**不得**改为「已交付」。

## 变更说明

承接归档裁剪项「量化产物随交付包」（原 task 1.6，本 change task 1.1/1.2）。复核结论：**该项目前仍阻塞，未产出量化产物、未产出 A/B 评测报告**；仅落地离线骨架（设计文档 + 脚本骨架 + 报告模板）。

## 现状（2026-12-08 实测 / 台账）

- **lineage 出货门槛未过**：见 `reports/0.1-lineage-gate-review.md`——judge_c verdict 未过、manifest/文档一致性未过、drafter_a 未审、产物实物不可复核；「未审不出货」。
- **重训前置未完成（task 0.2 BLOCKED_ENV）**：干净数据版 adapter 未重训；量化无被测对象。
- **GPU 资源未到位（task 0.3 BLOCKED_ENV）**：本机 8GB 不可行，80GB+ 实例与租期未落实；box（seetacloud）无地址 / 凭据不可达。
- **无可读量化产物**：仓内无 AWQ / GGUF 权重、无 vLLM / llama.cpp 私有推理加载记录、无 `reports/1.2-model-ab-eval.md`。
- **已落地的离线制品**：`offline-deliverables/1.1-quantization/quantization-design.md`（AWQ/GGUF 构建脚本骨架、构建器集成闸、A/B 评测报告模板、评测脚本骨架），待 GPU / 0.2 解除后实测填入。

## 修改点（待解除后再同步主 spec）

### 边界说明（主 spec 第 8-9 行附近）

**原文（保持不动）：**
> 边界说明（2026-10-12 归档裁剪）：「量化产物随交付包」（task 1.6）因训练数据
> lineage 审计未过、且量化所需 GPU 资源未到位而**未交付**，已从本 delta 撤下，
> 由后续 change `lex-private-distribution-full` 承接。

**待 task 1.1/1.2 解除并实测通过后，方可追加：**
> 2026-12-08 复核（`lex-private-distribution-full`）：量化产物（AWQ/GGUF）与 A/B 评测
> 报告**尚未交付**；阻塞于 lineage 门槛未过、0.2 干净数据版重训未完成、80GB+ GPU 未到位。
> 离线骨架见 `offline-deliverables/1.1-quantization/`。解除条件：0.2 完成 + GPU 到位 +
> lineage 审核通过 + 私有推理路径实测加载返回结果。

## 受影响 REQUIREMENTS

- **Requirement: lineage 审计出货门槛** — 无行为变更；门槛未过前构建器拒绝未审产物入包（闸逻辑保留）。
- **Requirement: 云端推理 v1 边界** — 无行为变更；私有化可用性**尚未验证**，不得标注已验证。
