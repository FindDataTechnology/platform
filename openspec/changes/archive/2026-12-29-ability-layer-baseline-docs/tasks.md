# Tasks

## 1. 产品蓝图与模式文档基线

- [x] 1.1 新增 `product-blueprints/ability-layer.yaml`（`product-blueprint/v1`，version 1）：O1–O7、4 个角色、`out_of_scope` 边界与 8 条 draft 故事（versioned-object/registry-api/rbac-operator/upgrade-safety/runtime-health/channel-governance/domain-import/multi-domain-rollout 规划项）
- [x] 1.2 新增 `docs/tide/sprints/spec-driven-ability-layer/ability-layer-foundation-spec/instance.json`（`doc-spec-driven-spec@1.0.0`）：目标、非目标、REQ-OBJECT-01…REQ-ROLLOUT-09、接口契约与验证方式
- [x] 1.3 新增 `docs/tide/sprints/spec-driven-ability-layer/ability-layer-foundation-change-summary/instance.json`（`doc-change-summary@1.0.0`）：本次基线交付的改动、验证回执、风险与后续事项
- [x] 1.4 新增 `docs/tide/sprints/spec-driven-ability-layer/README.md`：选择 spec-driven 的理由、基线文档使用方式、持续迭代流程、Workstream 创建与并行方式

## 2. 变更登记与规格增量

- [x] 2.1 新增本 change `proposal.md`（`story: none` + 豁免理由）与 `.openspec.yaml`（`schema: spec-driven`）
- [x] 2.2 新增 `specs/ability-layer-baseline-docs/spec.md` 规格增量与本 `tasks.md`
- [x] 2.3 新增活跃证据 change `openspec/changes/ability-layer-evidence/`（`acceptance.yaml` 15 条 `command-succeeds`、`proposal.md` stories 双侧声明、spec 与 tasks），蓝图 `links.changes` 指向它
- [x] 2.4 `openspec archive ability-layer-baseline-docs --yes` 归档并合入 `openspec/specs/ability-layer-baseline-docs/spec.md`（+4 added requirements）

## 3. 验证（2026-12-29 实测）

- [x] 3.1 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-layer.yaml` → `product-blueprints/ability-layer.yaml: OK — 8 story(ies), version 1` / `✔ strict 通过`（exit 0）
- [x] 3.2 `node scripts/check-story-acceptance-decl.mjs ability-layer-evidence` → `ability-layer-evidence: 15 scenario declaration(s) valid`（exit 0）
- [x] 3.3 `openspec validate ability-layer-baseline-docs --strict` → `Change 'ability-layer-baseline-docs' is valid`（exit 0，归档前）
- [x] 3.4 `openspec validate ability-layer-evidence --strict` → `Change 'ability-layer-evidence' is valid`（exit 0）
- [x] 3.5 `validateObjectDocument` 校验规格对象 → `status=present`，`对象实例有效（doc-spec-driven-spec@1.0.0 · review）`，checks=[no-placeholder-markers, refs-resolve]，errors=[] / warnings=[]
- [x] 3.6 `validateObjectDocument` 校验变更摘要对象 → `status=present`，`对象实例有效（doc-change-summary@1.0.0 · review）`，checks=[no-placeholder-markers, refs-resolve]，errors=[] / warnings=[]
- [x] 3.7 `node scripts/check-product-blueprint.mjs changes --json` → ability-layer 报告 errors=0 / warnings=0；`ability-layer-*` change 无 errors；全仓 11 条既有 errors 属其他方向
- [x] 3.8 `node facet/cli/facet.js mode explain spec-driven --strict --repo .` → ok=true、readiness.ok=true、11 项 checks、documents=[spec, change-summary]
- [x] 3.9 `git diff --check` → exit 0，无空白错误