# ability-training-baseline-docs Specification

## Purpose

为模型训练方向建立 Tide 可机检的产品蓝图与 `spec-driven` 开发模式基线文档：登记 ability 训练数据与训练闭环的长期契约、角色、边界与 5 条 draft 故事，并提供可复用的规格对象与变更摘要对象，使后续迭代以「先改规格、再实现/验证、land 交付摘要」的方式持续推进，而不是停留在零散提交与口头约定中。

## ADDED Requirements

### Requirement: ability-training 产品蓝图登记

`product-blueprints/ability-training.yaml` SHALL 通过 `product-blueprint/v1` strict 机检，包含 vision/problem/outcomes/roles/out_of_scope 与至少 5 条 Given/When/Then 完整的用户故事，并显式声明与 `bench-observation.yaml`、`ability-decision-model.yaml` 的边界。

#### Scenario: 蓝图 strict 校验通过且故事保持 draft

- **WHEN** 运行 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 退出 0，输出该蓝图 OK；5 条故事（`us-ability-training-lineage`、`us-ability-training-export`、`us-ability-training-readiness`、`us-ability-training-agentic-projection`、`us-ability-training-loop`）的 `status` 均为 `draft`，不伪造 `verified`，并含 `out_of_scope` 与 `uses.domains: [bench]`

### Requirement: spec-driven 模式基线文档对象

系统 SHALL 在 `docs/tide/sprints/spec-driven-ability-training/` 提供 `spec-driven` 模式要求的两个对象文档实例：规格（`doc-spec-driven-spec@1.0.0`）与变更摘要（`doc-change-summary@1.0.0`），两者 MUST 通过模板 pin、blocks schema、占位符与 refs 校验。

#### Scenario: 规格与变更摘要对象均通过对象模板校验

- **WHEN** 使用 `lib/development-doc-objects.js` 的 `validateObjectDocument` 校验 `ability-training-foundation-spec` 与 `ability-training-foundation-change-summary` 两个对象目录
- **THEN** 两者 `ok=true`，模板 pin 分别为 `doc-spec-driven-spec@1.0.0` 与 `doc-change-summary@1.0.0`，无占位符标记、refs 均解析到仓内真实文件，状态为 `review`

### Requirement: 后续迭代以规格为唯一事实源

后续对 ability-training 方向的实现 change SHALL 先更新规格对象再进入实现与验证；绑定蓝图故事的 change MUST 在 `proposal.md` 声明故事并在蓝图 `links.changes` 双侧登记，故事 `verified` 仅由 Tide gate/verdict 依据场景证据判定。

#### Scenario: 基线文档与工作流入口可发现

- **WHEN** 阅读 `docs/tide/sprints/spec-driven-ability-training/README.md` 并运行 `node facet/cli/facet.js mode explain spec-driven --strict --repo .`
- **THEN** 文档说明基线文档路径、specify→design→implement→verify→land 流程与创建 `--mode spec-driven --blueprint ability-training` Workstream 的方法；模式解释输出 `ok: true` 且包含 `doc-spec-driven-spec` 与 `doc-change-summary` 文档契约