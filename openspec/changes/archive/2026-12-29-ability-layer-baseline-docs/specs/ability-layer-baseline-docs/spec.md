# ability-layer-baseline-docs Specification

## Purpose

为 ability 层建立 Tide 可机检的产品蓝图与 `spec-driven` 开发模式基线文档：登记版本化 ability 对象、
注册表与运营面、升级安全、运行健康、通道治理与领域导入的长期契约、角色、边界与 8 条 draft 故事，
并提供可复用的规格对象与变更摘要对象，使后续迭代以「先改规格、再实现/验证、land 交付摘要」的方式
持续推进，而不是停留在零散提交与口头约定中。

## ADDED Requirements

### Requirement: ability-layer 产品蓝图登记

`product-blueprints/ability-layer.yaml` SHALL 通过 `product-blueprint/v1` strict 机检，包含
vision/problem/outcomes/roles/out_of_scope 与 8 条 Given/When/Then 完整的用户故事，并显式声明与
`ability-training.yaml`、`ability-decision-model.yaml`、`law-workbench.yaml` 的边界。

#### Scenario: 蓝图 strict 校验通过且故事保持 draft

- **WHEN** 运行 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-layer.yaml`
- **THEN** 退出 0，输出该蓝图 OK；8 条故事（`us-ability-versioned-object`、`us-ability-registry-api`、
  `us-ability-rbac-operator`、`us-ability-upgrade-safety`、`us-ability-runtime-health`、
  `us-ability-channel-governance`、`us-ability-domain-import`、`us-ability-multi-domain-rollout`）的
  `status` 均为 `draft`，不伪造 `verified`，并含 `out_of_scope` 与 `uses.domains: [facet]`

### Requirement: spec-driven 模式基线文档对象

系统 SHALL 在 `docs/tide/sprints/spec-driven-ability-layer/` 提供 `spec-driven` 模式要求的两个对象文档
实例：规格（`doc-spec-driven-spec@1.0.0`）与变更摘要（`doc-change-summary@1.0.0`），两者 MUST 通过模板
pin、blocks schema、占位符与 refs 校验。

#### Scenario: 规格与变更摘要对象均通过对象模板校验

- **WHEN** 使用 `lib/development-doc-objects.js` 的 `validateObjectDocument` 校验
  `ability-layer-foundation-spec` 与 `ability-layer-foundation-change-summary` 两个对象目录
- **THEN** 两者 `ok=true`，模板 pin 分别为 `doc-spec-driven-spec@1.0.0` 与 `doc-change-summary@1.0.0`，
  无占位符标记、refs 均解析到仓内真实文件，状态为 `review`

### Requirement: 后续迭代以规格为唯一事实源并支持并行

后续对 ability-layer 方向的实现 change SHALL 先更新规格对象再进入实现与验证；绑定蓝图故事的 change
MUST 在 `proposal.md` 声明故事并在蓝图 `links.changes` 双侧登记，故事 `verified` 仅由 Tide gate/verdict
依据场景证据判定。地基完成后的多领域推广 SHOULD 通过多个绑定同一蓝图、各自领域的 Workstream 并行推进。

#### Scenario: 基线文档与工作流入口可发现

- **WHEN** 阅读 `docs/tide/sprints/spec-driven-ability-layer/README.md` 并运行
  `node facet/cli/facet.js mode explain spec-driven --strict --repo .`
- **THEN** 文档说明基线文档路径、specify→design→implement→verify→land 流程、
  `--mode spec-driven --blueprint ability-layer` Workstream 创建与并行方式；模式解释输出 `ok: true`
  且 documents 包含 `doc-spec-driven-spec` 与 `doc-change-summary`

### Requirement: 已实现故事的场景证据 change 可发现

`openspec/changes/ability-layer-evidence/` SHALL 以 `acceptance.yaml` 声明 7 条已实现故事的全部 15 条
`command-succeeds` 场景，并在 `proposal.md` frontmatter 与 `## Stories` 双侧声明，使 `check-product-blueprint`
changes gate 无 `RELATION_ONE_SIDED` 错误。

#### Scenario: 证据 change 声明与蓝图关系通过机检

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-layer-evidence`、`openspec validate ability-layer-evidence --strict` 与 `node scripts/check-product-blueprint.mjs changes --json`
- **THEN** 声明校验输出 15 scenario declaration(s) valid（exit 0）、openspec 校验 valid；changes 报告中
  该 change 无双侧关系/故事声明缺失错误；其余在途 change 的既有错误与本方向无关