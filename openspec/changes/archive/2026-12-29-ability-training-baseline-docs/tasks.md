# Tasks

## 1. 产品蓝图与模式文档基线

- [x] 1.1 新增 `product-blueprints/ability-training.yaml`（`product-blueprint/v1`，version 1）：O1–O5、4 个角色、`out_of_scope` 边界与 5 条 draft 故事（lineage/export/readiness/agentic-projection/training-loop）
- [x] 1.2 新增 `docs/tide/sprints/spec-driven-ability-training/ability-training-foundation-spec/instance.json`（`doc-spec-driven-spec@1.0.0`）：目标、非目标、REQ 编号需求、接口契约与验证方式
- [x] 1.3 新增 `docs/tide/sprints/spec-driven-ability-training/ability-training-foundation-change-summary/instance.json`（`doc-change-summary@1.0.0`）：本次基线交付的改动、验证回执、风险与后续事项
- [x] 1.4 新增 `docs/tide/sprints/spec-driven-ability-training/README.md`：选择 spec-driven 的理由、基线文档使用方式与持续迭代流程

## 2. 变更登记与规格增量

- [x] 2.1 新增本 change `proposal.md`（`story: none` + 豁免理由）与 `.openspec.yaml`（`schema: spec-driven`）
- [x] 2.2 新增 `specs/ability-training-baseline-docs/spec.md` 规格增量与本 `tasks.md`

## 3. 验证（2026-12-29 实测）

- [x] 3.1 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → `product-blueprints/ability-training.yaml: OK — 5 story(ies), version 1` / strict 通过（exit 0）
- [x] 3.2 `validateObjectDocument` 校验规格对象 → `status=present`，`对象实例有效（doc-spec-driven-spec@1.0.0 · review）`，errors=[] / warnings=[]
- [x] 3.3 `validateObjectDocument` 校验变更摘要对象 → `status=present`，`对象实例有效（doc-change-summary@1.0.0 · review）`，errors=[] / warnings=[]
- [x] 3.4 `openspec validate ability-training-baseline-docs --strict` → `Change 'ability-training-baseline-docs' is valid`（exit 0）
- [x] 3.5 `node facet/cli/facet.js mode explain spec-driven --strict --repo .` → ok=true、readiness.ok=true、11 项 checks、documents=[spec, change-summary]（exit 0）
- [x] 3.6 `node scripts/check-product-blueprint.mjs changes --strict --json` → 本 change 0 条 errors/warnings（`story: none` 豁免有效）；全仓 exit 1 仅剩其他在途 change 的 11 条既有 errors，与本 change 无关
- [x] 3.7 `git diff --check` → exit 0，无空白错误