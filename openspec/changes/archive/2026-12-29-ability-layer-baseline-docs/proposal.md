---
story: none
story_exempt_reason: 纯蓝图与 spec-driven 基线文档，不交付或修改运行时能力
---

# Change: ability-layer-baseline-docs

## Why

ability 层（版本化 ability 对象、注册表与运营面、通道治理/灰度/回滚/健康观测、领域导入）已经在 FACET
连续迭代了 v1–v8 并完成法律 serious-text 8 个 ability 的线上导入，但这条长期迭代线一直没有 Tide
侧的产品蓝图与 `spec-driven` 模式基线：

- `product-blueprints/` 下只有相邻的 `ability-training.yaml`（训练数据导出与训练闭环）、
  `ability-decision-model.yaml`（ADM 选项打分模型）、`law-workbench.yaml`（法律领域交付形态），
  没有专门承载 ability 对象/注册表/通道治理/领域导入的蓝图；
- 证据散在 `openspec/specs/ability-*`（13+ 规格）、归档 change、`docs/ability-layer.md` 与提交历史里，
  没有统一的入口说明「下次迭代从哪条故事、哪条 REQ 开始」，也没有模式必选文档（spec / change-summary）；
- 用户明确要求：后续用 Tide 做长期迭代，先选合适的开发模式把地基（蓝图 + 规格 + 边界）打牢，
  地基完成后再按领域/故事并行推进（共享槽位，互不阻塞）。

本 change 只新增蓝图与基线文档，不改运行时代码、部署或既有蓝图；目的为后续按 `spec-driven` 模式
持续迭代提供唯一事实源。

## What Changes

1. 新增 `product-blueprints/ability-layer.yaml`（`schema: product-blueprint/v1`，version 1，updated 2026-12-29）：
   - 8 条 `status: draft` 用户故事：`us-ability-versioned-object`、`us-ability-registry-api`、
     `us-ability-rbac-operator`、`us-ability-upgrade-safety`、`us-ability-runtime-health`、
     `us-ability-channel-governance`、`us-ability-domain-import`（7 条已实现，`links.changes` 指向
     `ability-layer-evidence`），以及规划故事 `us-ability-multi-domain-rollout`（保持 draft、无 links）；
   - O1–O7 结果、4 个角色（能力作者 / 平台运营者 / 智能体运行者 / 领域方案负责人）、明确 `out_of_scope`
     与 `uses.domains: [facet]`；
   - 与 `ability-training.yaml`、`ability-decision-model.yaml`、`law-workbench.yaml` 的边界在文件头注释
     与 `out_of_scope` 中显式声明。
2. 新增 `spec-driven` 开发模式基线文档两个对象实例（模板 pin：`doc-spec-driven-spec@1.0.0`、
   `doc-change-summary@1.0.0`）：
   - `docs/tide/sprints/spec-driven-ability-layer/ability-layer-foundation-spec/instance.json`
     （规格：目标、非目标、9 条 REQ、接口契约、验证方式）；
   - `docs/tide/sprints/spec-driven-ability-layer/ability-layer-foundation-change-summary/instance.json`
     （本次蓝图与文档基线交付的变更摘要）。
3. 新增 `docs/tide/sprints/spec-driven-ability-layer/README.md`：说明选择 `spec-driven` 的原因、
   基线文档位置、如何以「先改规格再实现/验证/交付摘要」的方式持续迭代、以及如何创建绑定该蓝图的
   Workstream（地基期 pause，地基完成后按领域/故事并行 resume 或多 workstream 并行）。
4. 新增本 change 的规格增量（`specs/ability-layer-baseline-docs/spec.md`）与 `tasks.md`。

## Non-goals

- 本 change 是纯文档基线，不直接交付用户故事能力，因此声明 `story: none`（理由同 frontmatter）；
  蓝图中的 8 条故事全部保持 `draft`，等待证据 change 双侧登记后再由 Tide gate/verdict 判定 `verified`。
- 不修改任何运行时代码、部署或线上数据；不重跑法律导入。
- 不把蓝图中任何故事手改为 `verified`，不伪造 Tide 证据。
- 不声称 `us-ability-multi-domain-rollout` 已实现（明确标注规划中）。
- 不修改既有 `ability-training.yaml`、`ability-decision-model.yaml`、`law-workbench.yaml` 或其他蓝图。

## Impact

- 新增：`product-blueprints/ability-layer.yaml`、`docs/tide/sprints/spec-driven-ability-layer/**`、
  `openspec/changes/ability-layer-baseline-docs/**`、`openspec/changes/ability-layer-evidence/**`
  （活跃证据 change，独立登记 7 条已实现故事的场景声明）。
- 既有文件无改动；不触发运行时迁移。