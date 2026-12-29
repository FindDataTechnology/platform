---
story: none
story_exempt_reason: 纯蓝图与 spec-driven 基线文档，不交付或修改运行时能力
---

# Change: ability-training-baseline-docs

## Why

模型训练方向在 Tide 已有两条相邻蓝图：`bench-observation.yaml` 定义统一观测内核，`ability-decision-model.yaml` 定义 ADM 选项打分模型专属方案；但缺少专门承载「ability 层训练数据 → 就绪门禁 → 可消费训练包 → 训练/评估闭环」的产品蓝图与配套文档。

上游 `zhiyantai-internal` 已在 `docs/bench-observation-dogfood.md` §25–§48 连续迭代 v16–v24（ability 谱系与 spawn 快照、确定性导出、split 安全、泄漏诊断、增量合并、diff、SFT/agentic 打包、readiness 门禁、长度画像与产物索引），但这些能力目前没有 Tide 蓝图与 `spec-driven` 模式基线文档承接，后续迭代缺少稳定入口。

本 change 只新增蓝图与文档基线，不改代码、运行时或既有蓝图；目的为后续按 `spec-driven` 模式持续迭代提供唯一事实源。

## What Changes

1. 新增 `product-blueprints/ability-training.yaml`（`schema: product-blueprint/v1`，version 1，updated 2026-12-29）：
   - 5 条 `status: draft` 用户故事：`us-ability-training-lineage`、`us-ability-training-export`、`us-ability-training-readiness`、`us-ability-training-agentic-projection`、`us-ability-training-loop`；
   - O1–O5 结果、4 个角色、明确 `out_of_scope` 与 `uses.domains: [bench]`；
   - 与 `bench-observation.yaml`、`ability-decision-model.yaml` 的边界在文件头注释与 `out_of_scope` 中显式声明。
2. 新增 `spec-driven` 开发模式基线文档两个对象实例（模板 pin：`doc-spec-driven-spec@1.0.0`、`doc-change-summary@1.0.0`）：
   - `docs/tide/sprints/spec-driven-ability-training/ability-training-foundation-spec/instance.json`（规格：目标、非目标、REQ 编号、接口契约、验证方式）；
   - `docs/tide/sprints/spec-driven-ability-training/ability-training-foundation-change-summary/instance.json`（本次蓝图与文档基线交付的变更摘要）。
3. 新增 `docs/tide/sprints/spec-driven-ability-training/README.md`：说明选择 `spec-driven` 的原因、基线文档位置、后续如何以「先改规格再实现/验证/交付摘要」的方式持续迭代，以及如何创建绑定该蓝图的 Workstream。
4. 新增本 change 的规格增量（`specs/ability-training-baseline-docs/spec.md`）与 `tasks.md`。

## Non-goals

- 本 change 是纯文档基线，不直接交付用户故事能力，因此声明 `story: none`（理由同 frontmatter）；蓝图中的 5 条故事保持 `draft`，等待各自实现/证据 change 双侧登记后再由 Tide gate/verdict 判定 `verified`。
- 不修改任何运行时代码、部署或上游 `zhiyantai-internal` 仓。
- 不把蓝图中任何故事手改为 `verified`，不伪造 Tide 证据。
- 不声称故事 `us-ability-training-loop` 已实现（明确标注规划中）。
- 不修改既有 `bench-observation.yaml`、`ability-decision-model.yaml` 或其他蓝图，不重复观测内核/ADM 专属方案。

## Impact

- 新增：`product-blueprints/ability-training.yaml`、`docs/tide/sprints/spec-driven-ability-training/**`、`openspec/changes/ability-training-baseline-docs/**`。
- 既有文件无改动；不触发运行时迁移。