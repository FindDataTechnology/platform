# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/document-processing.yaml` 为 `us-dp-edit-in-place` 登记 `links.changes: [document-processing-edit-in-place-evidence]` 并追加蓝图 history v2（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/document-processing-edit-in-place/spec.md`，以真实可跑命令声明覆盖 `A1` / `A2`
- [x] 1.3 新增 `scripts/test-document-processing-stories.mjs`：直接调用模型操作、xlsx/pptx 映射、文档仓库与 REST 路由执行两条场景

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-document-processing-stories.mjs --story us-dp-edit-in-place --scenario A1` 与 `A2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs document-processing-edit-in-place-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/document-processing.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`
- [x] 2.3 复跑 `node --test test/office-*.test.mjs` 全绿

## Workflow follow-up

- 归档时合并 `specs/document-processing-edit-in-place/spec.md` 到 `openspec/specs/document-processing-edit-in-place/spec.md`，并确认 Goal Loop 扫描不再出现 `us-dp-edit-in-place` 缺口。